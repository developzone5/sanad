// version-check.test.mjs — the PR check that the plugin's version goes up when plugin files change (2026-12-10, owner).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decide, newer, isPluginFile, MANIFEST } from './version-check.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'version-check.mjs');

test('only files outside the plugin changed: no new version needed', () => {
  const d = decide({ changed: ['.github/workflows/tests.yml', 'README.md', 'LICENSE', 'index.html', 'logo.png', 'sanad.zip'], before: '1.0.0', after: '1.0.0' });
  assert.equal(d.ok, true, d.line);
});

test('a plugin file changed and the version stayed: the check fails and names the files', () => {
  for (const file of ['hooks/stop-gate.js', 'skills/sanad/SKILL.md', 'CLAUDE.md', 'settings.json', 'hooks/tests/plugin.test.mjs', MANIFEST]) {
    const d = decide({ changed: ['README.md', file], before: '1.2.3', after: '1.2.3' });
    assert.equal(d.ok, false, file);
    assert.match(d.line, /^VERSION: FAILED — plugin files changed \(/);
    assert.ok(d.line.includes(file), d.line);
    assert.ok(!d.line.includes('README.md'), 'a file outside the plugin is not named');
  }
});

test('the version must go up, not only change', () => {
  assert.equal(decide({ changed: ['hooks/x.js'], before: '1.2.3', after: '1.2.4' }).ok, true);
  assert.equal(decide({ changed: ['hooks/x.js'], before: '1.2.3', after: '1.3.0' }).ok, true);
  assert.equal(decide({ changed: ['hooks/x.js'], before: '1.9.9', after: '2.0.0' }).ok, true);
  assert.equal(decide({ changed: ['hooks/x.js'], before: '1.2.3', after: '1.2.2' }).ok, false);
  assert.equal(decide({ changed: ['hooks/x.js'], before: '1.10.0', after: '1.9.0' }).ok, false, 'numbers, not text');
  assert.equal(newer('1.10.0', '1.9.0'), true);
  assert.equal(newer('1.0.0', '1.0.0'), false);
});

test('a missing or malformed version on the branch fails; a base with no plugin yet passes with a version', () => {
  assert.equal(decide({ changed: ['hooks/x.js'], before: '1.0.0', after: '' }).ok, false);
  assert.equal(decide({ changed: ['hooks/x.js'], before: '1.0.0', after: '1.1' }).ok, false);
  assert.equal(decide({ changed: ['hooks/x.js'], before: '1.0.0', after: 'v1.1.0' }).ok, false);
  assert.equal(decide({ changed: ['hooks/x.js', MANIFEST], before: '', after: '1.0.0' }).ok, true);
});

test('Windows separators are read as the same file', () => {
  assert.equal(isPluginFile('.github\\workflows\\tests.yml'), false);
  assert.equal(isPluginFile('hooks\\stop-gate.js'), true);
});

// The command on a real repository: a base branch and a PR branch.
const dirs = [];
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'version-check-'));
  dirs.push(dir);
  const g = (...a) => { const r = spawnSync('git', a, { cwd: dir, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
  const write = (f, s) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), s); };
  const version = (v) => write(MANIFEST, JSON.stringify({ name: 'sanad', version: v }) + '\n');
  g('init', '-q', '-b', 'main'); g('config', 'user.name', 't'); g('config', 'user.email', 't@e.x'); g('config', 'core.autocrlf', 'false');
  version('1.0.0'); write('hooks/a.js', 'a\n'); write('README.md', 'r\n');
  g('add', '-A'); g('commit', '-qm', 'base'); g('switch', '-qc', 'pr');
  return { dir, g, write, version };
}
const check = (dir) => {
  const r = spawnSync(process.execPath, [SCRIPT, 'main'], { cwd: dir, encoding: 'utf8' });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
};

test('the command: a hook change without a new version is exit 1; with one it is exit 0; a README change alone is exit 0', () => {
  const r = repo();
  r.write('README.md', 'r2\n'); r.g('commit', '-qam', 'readme');
  assert.equal(check(r.dir).code, 0);
  r.write('hooks/a.js', 'b\n'); r.g('commit', '-qam', 'hook');
  const bad = check(r.dir);
  assert.equal(bad.code, 1, bad.out);
  assert.match(bad.out, /hooks\/a\.js/);
  r.version('1.0.1'); r.g('commit', '-qam', 'version');
  const ok = check(r.dir);
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /^VERSION: 1\.0\.0 → 1\.0\.1, 2 plugin file\(s\) changed$/m);
});

test('the command: a plugin file moved, unchanged, out of the plugin needs a new version too', () => {
  const r = repo();
  fs.mkdirSync(path.join(r.dir, '.github'), { recursive: true });
  r.g('mv', 'hooks/a.js', '.github/a.js'); r.g('commit', '-qm', 'move');
  const moved = check(r.dir);
  assert.equal(moved.code, 1, moved.out);
  assert.match(moved.out, /hooks\/a\.js/);
});

// 2026-12-15 (owner, 1.5.0 item 27): on Linux and macOS a write to a pipe finishes later, and process.exit() right after
// the line dropped it. Here stdout and stderr write later on every system, as a pipe does on Linux.
test('[1.5.0 27] the command prints its line when stdout and stderr write later, as a pipe on Linux does', () => {
  const late = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'version-late-')), 'late-out.cjs');
  dirs.push(path.dirname(late));
  fs.writeFileSync(late, 'for (const s of [process.stdout, process.stderr]) { const w = s.write.bind(s);\n'
    + '  s.write = (chunk, enc, cb) => { setImmediate(() => w(chunk, enc, cb)); return true; }; }\n');
  const later = (dir, ...a) => {
    const r = spawnSync(process.execPath, ['--require', late, SCRIPT, ...a], { cwd: dir, encoding: 'utf8' });
    return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
  };
  const r = repo();
  r.write('hooks/a.js', 'b\n'); r.g('commit', '-qam', 'hook');
  const bad = later(r.dir, 'main');
  assert.equal(bad.code, 1, bad.out);
  assert.match(bad.out, /^VERSION: FAILED — plugin files changed \(hooks\/a\.js\)/m);
  r.version('1.0.1'); r.g('commit', '-qam', 'version');
  const ok = later(r.dir, 'main');
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /^VERSION: 1\.0\.0 → 1\.0\.1, 2 plugin file\(s\) changed$/m);
  const none = later(r.dir);
  assert.equal(none.code, 2);
  assert.match(none.out, /^usage: node version-check\.mjs <base ref> \[<head ref>\]$/m);
});

test('the command: an unknown base ref or no base at all is exit 2', () => {
  const r = repo();
  const unknown = spawnSync(process.execPath, [SCRIPT, 'no-such-ref'], { cwd: r.dir, encoding: 'utf8' });
  assert.equal(unknown.status, 2, unknown.stdout + unknown.stderr);
  const none = spawnSync(process.execPath, [SCRIPT], { cwd: r.dir, encoding: 'utf8' });
  assert.equal(none.status, 2);
});
