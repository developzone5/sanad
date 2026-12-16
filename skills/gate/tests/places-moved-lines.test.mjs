// 2026-12-07 (bench 10, problem 6): a closed place whose label carries its start line (two declarations of one
// name, scope and parameter list: `apply(a, b) (line 2)`) reopened when lines were added above it, though its use
// lines read the same. A closed place whose use lines read the same, now at other line numbers in the same file,
// keeps its number and its outcome; a place whose use text changed reopens as before.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'places.mjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'places-moved-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
fs.writeFileSync(path.join(root, 'empty.gitconfig'), '');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(root, 'empty.gitconfig'), GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: path.join(root, 'state') });

const run = (args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', windowsHide: true });
const lineOf = (file) => fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => /^P\d+/.test(l));

// Two object members of one name and parameter list: each place's label carries its start line.
// The two use lines differ, so each place's text is its own.
const twins = (top = '', middle = '', second = '    return Validate(a, b) || a;') => top + [
  'export const schedule = {',
  '  apply(a, b) {',
  '    return Validate(a, b);',
  '  },',
  '};',
  middle + 'export const publishNow = {',
  '  apply(a, b) {',
  second,
  '  },',
  '};',
  '',
].join('\n');

function fixture(name, second) {
  const repo = fs.mkdtempSync(path.join(root, 'repo-'));
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (n, t) => { fs.mkdirSync(path.dirname(path.join(repo, n)), { recursive: true }); fs.writeFileSync(path.join(repo, n), t); };
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'core.autocrlf', 'false');
  write('src/rules.ts', 'export function Validate(a, b) { return a > b; }\n');
  write('src/paths.ts', twins('', '', second));
  git('add', '-A'); git('commit', '-qm', 'base');
  const out = path.join(root, name);
  const made = run(['--repo', repo, '--names', 'Validate', '--out', out]);
  assert.equal(made.status, 0, made.stdout + made.stderr);
  assert.deepEqual(lineOf(out).filter((l) => l.includes('src/paths.ts')), [
    'P1 · Validate · src/paths.ts · apply(a, b) (line 2) · lines 3 → ',
    'P2 · Validate · src/paths.ts · apply(a, b) (line 7) · lines 8 → ',
  ]);
  const closed = run(['--close', out, '--set', 'P1=C1', '--set', 'P2=none: publish now takes no date from the user', '--set', 'P3=none: the rule itself, its definition line']);
  assert.equal(closed.status, 0, closed.stdout + closed.stderr);
  return { write, out };
}

test('lines added above two closed same-label places: both stay closed with their numbers and outcomes', () => {
  const { write, out } = fixture('above.md');
  write('src/paths.ts', twins('// header\n// another\n'));
  const r = run(['--refresh', out, '--check', out]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^PLACES: 3 place\(s\), 0 open$/m);
  assert.deepEqual(lineOf(out).filter((l) => l.includes('src/paths.ts')), [
    'P1 · Validate · src/paths.ts · apply(a, b) (line 4) · lines 5 → C1',
    'P2 · Validate · src/paths.ts · apply(a, b) (line 9) · lines 10 → none: publish now takes no date from the user',
  ]);
});

test('a line added between them moves only the second: both stay closed', () => {
  const { write, out } = fixture('between.md');
  write('src/paths.ts', twins('', '// between\n'));
  const r = run(['--refresh', out, '--check', out]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(lineOf(out).filter((l) => l.includes('src/paths.ts')), [
    'P1 · Validate · src/paths.ts · apply(a, b) (line 2) · lines 3 → C1',
    'P2 · Validate · src/paths.ts · apply(a, b) (line 8) · lines 9 → none: publish now takes no date from the user',
  ]);
});

test('two closed places with the same use text, lines added above both: each keeps its own outcome, in file order', () => {
  const { write, out } = fixture('same-text.md', '    return Validate(a, b);');
  write('src/paths.ts', twins('// header\n', '', '    return Validate(a, b);'));
  const r = run(['--refresh', out, '--check', out]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(lineOf(out).filter((l) => l.includes('src/paths.ts')), [
    'P1 · Validate · src/paths.ts · apply(a, b) (line 3) · lines 4 → C1',
    'P2 · Validate · src/paths.ts · apply(a, b) (line 8) · lines 9 → none: publish now takes no date from the user',
  ]);
});

test('lines added above and the use text of one place edited: that place reopens, the other keeps its close', () => {
  const { write, out } = fixture('edited.md');
  write('src/paths.ts', twins('// header\n', '', '    return Validate(b, a) || a;'));
  const r = run(['--refresh', out, '--check', out]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const rows = lineOf(out).filter((l) => l.includes('src/paths.ts'));
  assert.ok(rows.includes('P1 · Validate · src/paths.ts · apply(a, b) (line 3) · lines 4 → C1'), rows.join('\n'));
  // The edited place is no longer closed: its old outcome is not carried onto the new text.
  assert.ok(!rows.some((l) => /\(line 8\) · lines 9 → none:/.test(l)), rows.join('\n'));
  assert.ok(r.stdout.split(/\r?\n/).some((l) => /^OPEN: P\d+ · Validate · src\/paths\.ts · apply\(a, b\) \(line 8\)/.test(l)), r.stdout);
});
