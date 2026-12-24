// 2026-12-22 (review of 1.6.5): the commit guard scanned the wrong folder or the wrong files. A folder change inside a
// function or a script block that does not run here moved the scan away, a commit that runs elsewhere was scanned here, and
// a redirect or a `:/` was read as a file name. The real hook gets synthetic PreToolUse input on temporary repositories;
// no command under test is ever run.
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read2-folder-'));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 }); } catch { /* temp dir */ } });
const state = path.join(root, 'state');
fs.mkdirSync(state);
// Every git command names its temporary repository in full.
function gitIn(dir, ...args) {
  assert.ok(path.resolve(dir).startsWith(root + path.sep), 'a folder of this test: ' + dir);
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
}

// The commit guard with a five-minute scan budget, so a busy machine cannot turn its answer (as guard-gaps.test.mjs does).
const copy = path.join(root, 'hooks');
fs.cpSync(path.join(hooks, 'lib'), path.join(copy, 'lib'), { recursive: true });
fs.writeFileSync(path.join(copy, 'precommit-guard.js'),
  fs.readFileSync(path.join(hooks, 'precommit-guard.js'), 'utf8').replace(/^const DEADLINE_MS = \d+;/m, 'const DEADLINE_MS = 300000;'));

function seed(dir) {
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  gitIn(dir, 'init', '-q', '-b', 'feature');
  gitIn(dir, 'config', 'user.name', 'walk'); gitIn(dir, 'config', 'user.email', 'walk@example.com'); gitIn(dir, 'config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(dir, 'a.txt'), '1\n'); fs.writeFileSync(path.join(dir, 'src', 'b.js'), '1\n');
  gitIn(dir, 'add', 'a.txt', 'src/b.js'); gitIn(dir, 'commit', '-q', '-m', 'test: seed');
  fs.writeFileSync(path.join(dir, 'a.txt'), '2\n'); fs.writeFileSync(path.join(dir, 'src', 'b.js'), '2\n');
  gitIn(dir, 'add', 'a.txt');
}
// <name>/repo: a clean staged file and one untracked file; <name>/plain: no repository; <name>/other: a clean repository.
function place(name, file, text) {
  const dir = path.join(root, name, 'repo');
  seed(dir); seed(path.join(root, name, 'other')); fs.mkdirSync(path.join(root, name, 'plain'));
  fs.writeFileSync(path.join(dir, file), text);
  return dir;
}
// Made-up values, put together here so no secret-shaped text stands in this file.
const withKey = place('key', 'key.txt', 'id = AK' + 'IA' + 'Z'.repeat(16) + '\n');
const withConfig = place('config', 'local.yml', 'pass' + 'word: ' + 'Zq' + '7!' + 'kP\n');

function decide(command, tool, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(copy, 'precommit-guard.js')], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, SANAD_STATE_DIR: state } });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code !== 0) return reject(new Error(command + ': ' + err));
      const h = out.trim() ? JSON.parse(out).hookSpecificOutput : {};
      resolve({ decision: h.permissionDecision || 'allow', reason: h.permissionDecisionReason || '' });
    });
    child.stdin.end(JSON.stringify({ session_id: 'r165-read2', cwd, tool_name: tool, hook_event_name: 'PreToolUse', tool_input: { command } }));
  });
}
// Every command, four hooks at a time; the message lists each one that got none of the answers in `wanted`.
async function every(commands, wanted, { tool = 'Bash', cwd = withKey, reason } = {}) {
  const wrong = [], list = [...commands];
  const next = async () => {
    for (let c = list.shift(); c; c = list.shift()) {
      const d = await decide(c, tool, cwd);
      if (!wanted.includes(d.decision) || (reason && !reason.test(d.reason))) wrong.push(c + '\n    -> ' + d.decision + ' ' + d.reason);
    }
  };
  await Promise.all([next(), next(), next(), next()]);
  assert.deepEqual(wrong, [], 'expected ' + wanted.join(' or ') + ' for each');
}
const PS = 'PowerShell';
const KEY = /AWS access key id/;

test('a folder change inside a function that does not run leaves the scan in this folder', () => every([
  'deploy() { cd ../plain; true; }; git commit -m x key.txt', 'f() { true; cd ../plain; }; git commit -m x key.txt', 'function deploy { cd ../plain; true; }; git commit -m x key.txt',
  'deploy() {\n  # a note {\n  cd ../plain\n}\ngit commit -m x key.txt'], ['deny'], { reason: KEY }));

test('a folder change inside a script block leaves the scan here, or the folder unknown', async () => {
  await every(['Start-Job { cd ../plain; npm run dev }; git commit -m x key.txt', '$j = Start-Job { cd ../plain; npm run dev }; git commit -m x key.txt',
    'function Show-Other { cd ../plain; git status }; git commit -m x key.txt', 'Invoke-Command -ComputerName srv { cd C:\\app; git pull }; git commit -m x key.txt'], ['deny'], { tool: PS, reason: KEY });
  await every(['1..2 | ForEach-Object { cd ../plain }; git commit -m x key.txt', 'Invoke-Command { cd ../plain; git pull }; git commit -m x key.txt'], ['ask', 'deny'], { tool: PS });
});

test('a function that is called may have moved the folder: the commit after it is never let through', async () => {
  await every(['deploy() { cd ../plain; true; }; deploy; git commit -m x key.txt', 'a() { cd ../plain; }; b() { a; }; b; git commit -m x key.txt',
    'f() { git commit -m x; }; cd ../other; f'], ['ask', 'deny']);
  await every(['function Show-Other { cd ../plain; git status }; Show-Other; git commit -m x key.txt'], ['ask', 'deny'], { tool: PS });
});

test('a commit that runs elsewhere asks: this folder says nothing about it', async () => {
  await every(['Invoke-Command -ComputerName srv -ScriptBlock { git commit -m x }', 'Start-Job -WorkingDirectory C:\\other { git commit -m x }',
    'Start-Process git -ArgumentList "commit -m x" -WorkingDirectory:C:\\other', 'Start-Process git -ArgumentList "commit -m x" -WorkingDirectory C:\\other'], ['ask'], { tool: PS });
  // 2026-12-22 (third review of 1.6.5): this one stood above as asked. It names no other folder, so this one is scanned
  // first now, and the key staged here refuses it.
  await every(['Start-Process git -ArgumentList "commit -m x" @opts'], ['deny'], { tool: PS, reason: KEY });
});

test('the command of a rebase or a bisect is scanned in the repository git was sent to', async () => {
  const other = path.join(root, 'sent');
  seed(other);
  fs.writeFileSync(path.join(other, 'a.txt'), 'id = AK' + 'IA' + 'Z'.repeat(16) + '\n');
  gitIn(other, 'add', 'a.txt');
  await every(['git -C ../../sent rebase --exec "git commit --amend --no-edit" HEAD~2', 'git -C ../../sent bisect run git commit -m x'], ['deny'], { reason: KEY });
});

test('a redirect is no file of the commit: an untracked config file it does not take is left alone', async () => {
  await every(['git commit -m x > /dev/null', 'git commit -q -m "a message" >/dev/null 2>&1', 'git add src/b.js > /dev/null && git commit -m x'], ['allow'], { cwd: withConfig });
  await every(['git commit -m x 2>$null', 'git commit -m "a message" > $null', 'git add src/b.js 2>$null; git commit -m x'], ['allow'], { cwd: withConfig, tool: PS });
  await every(['git add local.yml >/dev/null && git commit -m x', 'git add local.yml>/dev/null && git commit -m x', 'git commit -m "> note" local.yml'], ['ask'], { cwd: withConfig, reason: /`local\.yml`, line 1/ });
});

test('a path that starts with a colon counts as every file', () => every(
  ['git commit -m x :/', "git add ':(top)' && git commit -m x", "git add ':!docs' && git commit -m x"], ['ask'], { cwd: withConfig, reason: /`local\.yml`, line 1/ }));

test('git stage, and an add sent to another folder of the same repository, are scanned like git add', async () => {
  await every(['git -C src add ../key.txt && git commit -m x', 'git stage key.txt && git commit -m x'], ['deny'], { reason: KEY });
  await every(['git -C src add ../local.yml && git commit -m x', 'git stage local.yml && git commit -m x'], ['ask'], { cwd: withConfig, reason: /`local\.yml`, line 1/ });
});

test('control: ordinary commits, functions and blocks are not stopped', async () => {
  await every(['git commit -m x', 'git add src/b.js && git commit -m x', 'build() { npm run build; }; build && git commit -m x', 'git commit \\\n  -m "a message"',
    'git -C ../other add a.txt && git commit -m x', "git commit -m \"$(cat <<'EOF'\nfix: a thing\n\nwhy (it) matters; and {more}\nEOF\n)\""], ['allow'], { cwd: withConfig });
  await every(['foreach ($f in Get-ChildItem) { Write-Host $f.Name }; git commit -m "fix: a thing"', 'git commit `\n  -m "a message"'], ['allow'], { cwd: withConfig, tool: PS });
});
