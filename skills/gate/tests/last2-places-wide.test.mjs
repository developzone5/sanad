// 2026-12-08 (owner, last fix part 2, C1; test 11 problem 1): "The places search says at once when its first term is too
// wide (test 11: UserRole, 150 files, 162 extra places) and asks for a narrower term before it lists." The real CLI runs
// on a real temp git repository.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'places.mjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'places-wide-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
fs.writeFileSync(path.join(root, 'empty.gitconfig'), '');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(root, 'empty.gitconfig'), GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: path.join(root, 'state') });

// `count` product files use UserRole (most as UserRole.Admin), one uses roleLabel, and one test file uses UserRole.
function fixture(count) {
  const repo = fs.mkdtempSync(path.join(root, 'repo-'));
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (n, t) => { fs.mkdirSync(path.dirname(path.join(repo, n)), { recursive: true }); fs.writeFileSync(path.join(repo, n), t); };
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'core.autocrlf', 'false');
  for (let i = 0; i < count; i++) write(`src/f${i}.ts`, `export function use${i}() {\n  return ${i % 3 ? 'UserRole.Admin' : 'UserRole.Teacher'};\n}\n`);
  write('src/label.ts', 'export function roleLabel(r) {\n  return UserRole[r];\n}\n');
  write('src/label.test.ts', "it('UserRole', () => roleLabel(1));\n");
  git('add', '-A'); git('commit', '-qm', 'base');
  return repo;
}
const run = (args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', windowsHide: true });

test('C1: a name in more than 100 product files stops at once with TOO WIDE, writes no list, exits 2', () => {
  const repo = fixture(150);
  const out = path.join(root, 'wide-a', 'places.md');
  const r = run(['--repo', repo, '--names', 'UserRole,roleLabel', '--out', out]);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  // 150 product files plus label.ts; the test file is not counted.
  assert.match(r.stderr, /^TOO WIDE: UserRole is in 151 files — give a narrower term: the function, field or key the change touches \(e\.g\. UserRole\.Admin\)$/m);
  assert.doesNotMatch(r.stderr, /TOO WIDE: roleLabel/, 'a narrow name is not named');
  assert.match(r.stderr, /add --wide "<why>"/);
  assert.equal(fs.existsSync(out), false, 'no places.md is written');
  assert.doesNotMatch(r.stdout, /^P\d+ /m, 'nothing is listed');
});

test('C1: --wide "<why>" lists the wide name anyway and keeps the why in places.md; a rerun keeps it', () => {
  const repo = fixture(150);
  const out = path.join(root, 'wide-b', 'places.md');
  const r = run(['--repo', repo, '--names', 'UserRole', '--out', out, '--wide', 'the change renames the enum itself']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /WIDE: UserRole is used in 151 files/);
  const text = fs.readFileSync(out, 'utf8');
  assert.match(text, /^Wide: \{"UserRole":"the change renames the enum itself"\}$/m);
  // A second run on the same list (a stored name) is not stopped again, and keeps the why.
  const again = run(['--repo', repo, '--names', 'UserRole,roleLabel', '--out', out]);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.match(fs.readFileSync(out, 'utf8'), /^Wide: \{"UserRole":"the change renames the enum itself"\}$/m);
  // A short why is refused.
  const short = run(['--repo', repo, '--names', 'UserRole', '--out', path.join(root, 'wide-c.md'), '--wide', 'ok']);
  assert.equal(short.status, 2);
  assert.match(short.stderr, /--wide needs a why of at least 12 characters/);
});

test('C1: 41 to 100 files still list as before (finding 9), and a Type.Member name is never stopped', () => {
  const repo = fixture(99);
  const out = path.join(root, 'wide-d.md');
  const r = run(['--repo', repo, '--names', 'UserRole', '--out', out]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /WIDE: UserRole is used in 100 files/, '100 files: past MAX_FILES, at the stop limit: listed');
  const repo2 = fixture(150);
  const r2 = run(['--repo', repo2, '--names', 'UserRole.Admin', '--out', path.join(root, 'wide-e.md')]);
  assert.doesNotMatch(r2.stderr, /TOO WIDE/, r2.stderr);
});
