// 2026-12-07 (owner, speed part 1): the start and end commands (run-steps.mjs), on a real repository.
// Review of the release (Codex notes 8, 9 and 10): a start run again with a new name searches again and keeps the list;
// the printed record command quotes a notes folder with a space; end reads the notes folder it was given in every step.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const sanad = path.join(here, '..', 'scripts', 'sanad.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'run-steps-'))).replace(/\\/g, '/');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const config = root + '/gitconfig';
fs.writeFileSync(config, '[user]\n\tname = t\n\temail = t@e.x\n[core]\n\tautocrlf = false\n[sanad]\n\tintegration = staging\n\tengine = claude\n');
const env = { ...process.env, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: root + '/state' };
for (const k of Object.keys(env)) if (/^SANAD_(?!STATE_DIR)|^NODE_TEST_CONTEXT$/.test(k)) delete env[k];
const repo = root + '/shop';
const git = (...a) => { const r = spawnSync('git', a, { cwd: repo, env, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
const run = (...a) => { const r = spawnSync(process.execPath, [sanad, ...a], { cwd: repo, env, encoding: 'utf8', timeout: 240000 }); return `${r.stdout || ''}${r.stderr || ''}`; };

fs.mkdirSync(repo + '/src', { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'staging', repo], { env });
fs.writeFileSync(repo + '/src/due.mjs', 'export function dueLabel(d) { return d ? `Due ${d}` : ""; }\nexport function shipLabel(d) { return d ? `Ships ${d}` : ""; }\n');
fs.writeFileSync(repo + '/src/list.mjs', "import { dueLabel, shipLabel } from './due.mjs';\nexport const row = (o) => `${dueLabel(o.due)} ${shipLabel(o.ship)}`;\n");
git('add', '-A'); git('commit', '-qm', 'base'); git('update-ref', 'refs/remotes/origin/staging', 'HEAD'); git('switch', '-qc', 'fix/due');

test('start: a folder with a space is quoted in the printed record command, and a new name searches again', () => {
  const notes = root + '/my notes/due';
  fs.mkdirSync(notes, { recursive: true });
  fs.writeFileSync(notes + '/ticket-text.md', 'An order with no due date shows "No date".\n');
  fs.writeFileSync(notes + '/design.md', 'Change dueLabel.\nNo new helper.\nCallers stay.\nNOT: a check in the row — the label would differ\n');
  const first = run('start', '--repo', repo, '--notes', notes, '--names', 'dueLabel', '--side', 'app', '--cwd', repo, '--fix-files', 'src/due.mjs', '--', 'node', '--test', 'src/due.test.mjs');
  const done = /^START DONE: .*then: (node .*)$/m.exec(first);
  assert.ok(done, first);
  assert.match(done[1], /--record '[^']*my notes\/due\/siblings-report\.md' --notes '[^']*my notes\/due'$/);
  const before = fs.readFileSync(notes + '/places.md', 'utf8');
  assert.doesNotMatch(before, /shipLabel/);
  const again = run('start', '--repo', repo, '--notes', notes, '--names', 'shipLabel');
  assert.match(again, /^RUN STEP \d+ \(places\): \$ .*--names shipLabel/m, again);
  const after = fs.readFileSync(notes + '/places.md', 'utf8');
  assert.match(after, /shipLabel/, 'the new name is searched');
  assert.match(after, /dueLabel/, 'the earlier names stay');
});

test('end: every step reads the notes folder it was given, even when another task is the current one', () => {
  const a = root + '/notes-a', b = root + '/notes-b';
  for (const d of [a, b]) fs.mkdirSync(d, { recursive: true });
  run('start', '--repo', repo, '--notes', a);
  run('start', '--repo', repo, '--notes', b);
  const out = run('end', '--repo', repo, '--notes', a);
  const steps = out.split('\n').filter((l) => /^RUN STEP \d+ \([^)]*\): \$ /.test(l));
  assert.ok(steps.length >= 1, out);
  for (const l of steps) assert.match(l, new RegExp(`--notes ${a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s|$)`), l);
});
