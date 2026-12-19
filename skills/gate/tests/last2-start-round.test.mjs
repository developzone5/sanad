// 2026-12-08 (owner, last fix part 2, C2 C3 C5; test 11 problems 2, 4 and 8): start run again keeps what is written; the
// test command is saved before its files exist and a fix file named from the side's folder is stored from the top; a
// squash that keeps the tree keeps the self-read; two commits are said before the round starts any check.
import './safe-env.mjs';
import './neutral-git-config.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main, readFacts, sameFolder } from '../scripts/sanad.mjs';
import { bashEnv, gitBash } from '../scripts/git-bash.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-last2-start-'));
const gitIn = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
let cases = 0;
function fixture() {
  const dir = path.join(root, 'case-' + (++cases));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(path.join(repo, 'web', 'src'), { recursive: true });
  gitIn(repo, 'init', '-q', '-b', 'base');
  fs.writeFileSync(path.join(repo, 'web', 'src', 'a.ts'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(repo, 'web', 'src', 'b.ts'), 'export const b = 1;\n');
  gitIn(repo, 'add', '.');
  gitIn(repo, 'commit', '-q', '-m', 'base');
  gitIn(repo, 'checkout', '-q', '-b', 'feat');
  const fx = { dir, repo, notes: path.join(dir, 'notes'), state: path.join(dir, 'state') };
  process.env.SANAD_STATE_DIR = fx.state;
  return fx;
}
async function cmd(fx, ...args) {
  process.env.SANAD_STATE_DIR = fx.state;
  const lines = [];
  const status = await main([args[0], '--repo', fx.repo, ...args.slice(1)], (l) => lines.push(l), { sessionNotes: () => ({ known: true, all: [] }) });
  return { status, out: lines.join('\n') };
}
const taskOf = (fx) => JSON.parse(fs.readFileSync(path.join(fx.notes, 'task.json'), 'utf8'));
const sideOf = (fx, name = 'page') => taskOf(fx).sides.find((s) => s.name === name);

test('C2: start run again with a new test command keeps the side\'s folder, fix files and every written answer', async () => {
  const fx = fixture();
  const first = await cmd(fx, 'start', '--notes', fx.notes, '--base', 'base', '--side', 'page', '--cwd', 'web', '--fix-files', 'web/src/a.ts', '--', 'npx', 'vitest', 'run', 'src/a.test.ts');
  assert.equal(first.status, 0, first.out);
  const written = {
    'siblings.md': 'J1 · web/src/x.ts:3 · helper — the same job → reuse: the helper follows it\nD1 · agree — one helper → follow\n',
    'places.md': 'P1 · web/src/a.ts · lines 1 → C1\n',
    'check.md': '[T1] the role shows in Arabic\n',
    'design.md': 'one helper\nNOT: two helpers — one list\n',
    'decisions.json': JSON.stringify({ decisions: [{ kind: 'mine', words: 'keep it', why: 'simple' }] }),
  };
  for (const [n, t] of Object.entries(written)) fs.writeFileSync(path.join(fx.notes, n), t);
  // The rerun of test 11: the side again, with the new test command, and no --cwd and no --fix-files.
  const again = await cmd(fx, 'start', '--notes', fx.notes, '--base', 'base', '--side', 'page', '--', 'npx', 'vitest', 'run', 'src/a.test.ts', 'src/b.test.ts');
  assert.equal(again.status, 0, again.out);
  const side = sideOf(fx);
  assert.deepEqual(side.testCommand, ['npx', 'vitest', 'run', 'src/a.test.ts', 'src/b.test.ts'], 'the new test command is saved');
  assert.deepEqual(side.fixFiles, ['web/src/a.ts'], 'the fix files given before are kept');
  // 2026-12-09 (CI of PR #100): on the GitHub runner fx.repo is written C:\Users\RUNNER~1\... and git writes the same
  // folder C:/Users/runneradmin/...: the folders are compared, not their spelling.
  assert.ok(sameFolder(side.cwd, path.join(fx.repo, 'web')), `the side's folder given before is kept: ${side.cwd}`);
  for (const [n, t] of Object.entries(written)) assert.equal(fs.readFileSync(path.join(fx.notes, n), 'utf8'), t, `${n} is kept as written`);
  // The side named with only --fix-files keeps its test command.
  const third = await cmd(fx, 'start', '--notes', fx.notes, '--side', 'page', '--fix-files', 'web/src/b.ts');
  assert.equal(third.status, 0, third.out);
  assert.deepEqual(sideOf(fx).testCommand, ['npx', 'vitest', 'run', 'src/a.test.ts', 'src/b.test.ts']);
  assert.deepEqual(sideOf(fx).fixFiles, ['web/src/b.ts']);
});

test('C3: the test command is saved before its files exist; a fix file from the side\'s folder is stored from the top; one found nowhere is refused', async () => {
  const fx = fixture();
  const r = await cmd(fx, 'start', '--notes', fx.notes, '--base', 'base', '--side', 'page', '--cwd', 'web', '--fix-files', 'src/a.ts,web/src/b.ts', '--', 'npx', 'vitest', 'run', 'src/not-written-yet.test.ts');
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(sideOf(fx).testCommand, ['npx', 'vitest', 'run', 'src/not-written-yet.test.ts'], 'saved as given');
  assert.deepEqual(sideOf(fx).fixFiles, ['web/src/a.ts', 'web/src/b.ts'], 'stored repo-relative');
  const before = fs.readFileSync(path.join(fx.notes, 'task.json'), 'utf8');
  const bad = await cmd(fx, 'start', '--notes', fx.notes, '--side', 'page', '--fix-files', 'lib/missing.ts', '--', 'npx', 'vitest', 'run');
  assert.notEqual(bad.status, 0, 'refused at once');
  assert.match(bad.out, /--fix-files lib\/missing\.ts: no such file, and its folder is found neither from the repository top \(.*\/repo\/lib\/missing\.ts\) nor from the side's folder \(.*\/repo\/web\/lib\/missing\.ts\)/);
  assert.equal(fs.readFileSync(path.join(fx.notes, 'task.json'), 'utf8'), before, 'nothing is saved on a refusal');
});

// The walk "a Small task that adds a new helper file" (2026-12-08): a fix file the fix will create is not refused.
test('C3: a fix file the fix will create is kept: in a folder that exists, or inside the side\'s folder', async () => {
  const fx = fixture();
  const r = await cmd(fx, 'start', '--notes', fx.notes, '--base', 'base', '--side', 'page', '--cwd', 'web', '--fix-files', 'src/new.ts,web/helpers/when.ts,web/src/a.ts', '--', 'npx', 'vitest', 'run');
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(sideOf(fx).fixFiles, ['web/src/new.ts', 'web/helpers/when.ts', 'web/src/a.ts'], 'new files stored from the top');
  const fy = fixture();
  const top = await cmd(fy, 'start', '--notes', fy.notes, '--base', 'base', '--side', 'app', '--cwd', fy.repo, '--fix-files', 'lib/when.ts', '--', 'npx', 'vitest', 'run');
  assert.equal(top.status, 0, top.out);
  assert.deepEqual(sideOf(fy, 'app').fixFiles, ['lib/when.ts'], 'the side is the top: a new folder is fine');
});

test('C5a: after a squash that keeps the tree the self-read record counts for HEAD; another tree makes it due again', async () => {
  const fx = fixture();
  await cmd(fx, 'start', '--notes', fx.notes, '--base', 'base', '--side', 'page', '--cwd', 'web', '--fix-files', 'web/src/a.ts', '--', 'npx', 'vitest', 'run');
  fs.writeFileSync(path.join(fx.repo, 'web', 'src', 'a.ts'), 'export const a = 2;\n');
  gitIn(fx.repo, 'commit', '-q', '-am', 'fix(a): one');
  fs.writeFileSync(path.join(fx.repo, 'web', 'src', 'b.ts'), 'export const b = 2;\n');
  gitIn(fx.repo, 'commit', '-q', '-am', 'fix(b): two');
  const read = await cmd(fx, 'self-read', '--notes', fx.notes, '--found', 'none: every hunk read');
  assert.equal(read.status, 0, read.out);
  const tree = gitIn(fx.repo, 'rev-parse', 'HEAD^{tree}');
  gitIn(fx.repo, 'reset', '-q', '--soft', 'base');
  gitIn(fx.repo, 'commit', '-q', '-m', 'fix(ab): both');
  assert.equal(gitIn(fx.repo, 'rev-parse', 'HEAD^{tree}'), tree, 'the squash keeps the tree');
  let f = readFacts({ repo: fx.repo, notes: fx.notes });
  assert.equal(f.selfRead, f.git.head, 'the record of the same tree counts for the squash commit');
  fs.writeFileSync(path.join(fx.repo, 'web', 'src', 'a.ts'), 'export const a = 3;\n');
  gitIn(fx.repo, 'commit', '-q', '-a', '--amend', '--no-edit');
  f = readFacts({ repo: fx.repo, notes: fx.notes });
  assert.notEqual(f.selfRead, f.git.head, 'a commit with other code makes the self-read due again');
});

test('C5b: with two commits since the base, round says SQUASH FIRST with the exact command and starts no check', async () => {
  const fx = fixture();
  await cmd(fx, 'start', '--notes', fx.notes, '--base', 'base', '--side', 'page', '--cwd', 'web', '--fix-files', 'web/src/a.ts', '--', 'npx', 'vitest', 'run');
  fs.writeFileSync(path.join(fx.repo, 'web', 'src', 'a.ts'), 'export const a = 2;\n');
  gitIn(fx.repo, 'commit', '-q', '-am', 'fix(a): one');
  fs.writeFileSync(path.join(fx.repo, 'web', 'src', 'b.ts'), 'export const b = 2;\n');
  gitIn(fx.repo, 'commit', '-q', '-am', 'fix(b): two');
  await cmd(fx, 'self-read', '--notes', fx.notes, '--found', 'none: every hunk read');
  const from = gitIn(fx.repo, 'merge-base', 'base', 'HEAD');
  const r = await cmd(fx, 'round', '--notes', fx.notes);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /^SQUASH FIRST: 2 commits since base/m);
  assert.ok(r.out.includes(`$ git -C ${gitIn(fx.repo, 'rev-parse', '--show-toplevel')} reset --soft ${from} && git -C `), r.out);
  assert.doesNotMatch(r.out, /RUN STEP/, 'no check started');
});

// Review by Codex (2026-12-08): the printed squash works in a folder with a space, run as printed.
test('C5b: the squash command quotes a folder with a space and runs as printed', async () => {
  const { squashCommand } = await import('../scripts/check-commits.mjs');
  const repo = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'last2-sq-')), 'My Project');
  fs.mkdirSync(repo);
  gitIn(repo, 'init', '-q', '-b', 'base');
  fs.writeFileSync(path.join(repo, 'a.txt'), '1\n'); gitIn(repo, 'add', 'a.txt'); gitIn(repo, 'commit', '-q', '-m', 'base');
  const from = gitIn(repo, 'rev-parse', 'HEAD');
  for (const n of ['2', '3']) { fs.writeFileSync(path.join(repo, 'a.txt'), n + '\n'); gitIn(repo, 'commit', '-q', '-am', 'c' + n); }
  const line = squashCommand(repo, from).replace('MESSAGE', 'one');
  assert.ok(line.startsWith(`git -C '${repo.replace(/\\/g, '/')}' reset --soft ${from}`), line);
  const who = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
  const r = spawnSync(gitBash().exe, ['-c', line], { encoding: 'utf8', windowsHide: true, env: { ...bashEnv(), ...who } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(gitIn(repo, 'rev-list', '--count', `${from}..HEAD`), '1');
});
