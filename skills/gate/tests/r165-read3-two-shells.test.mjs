import './safe-env.mjs';
import './neutral-git-config.mjs';
// 2026-12-22 (third read of 1.6.5): "PowerShell still rejects paths containing both an apostrophe and `$`. Resume retains Bash
// escaping." The example of a tool's help (help.mjs) and the command a resumed task is told to run (hooks/lib/task-resume.cjs)
// are read back here by both shells. Everything is written under this test's own temp folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { helpText } from '../scripts/help.mjs';
import { setTaskDir, writeTask } from '../scripts/notes-dir.mjs';

const { resumeLines } = createRequire(import.meta.url)(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'hooks', 'lib', 'task-resume.cjs'));
const root = String(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read3-shells-'))));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
const slash = (p) => p.replace(/\\/g, '/');
const FOLDERS = ["O'Brien $x", "it's `x` & R’s $(y)", "O'Brien", 'R&D', 'my tools', "'$HOME'"];

// The words after `node` of each command, as the shell gives them to it.
function inPowerShell(commands) {
  const script = "function node { ($args | ForEach-Object { ([char[]][string]$_ | ForEach-Object { [int]$_ }) -join ',' }) -join ' ' }\n" + commands.join('\n');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { encoding: 'utf8', windowsHide: true });
  return r.stdout.trim().split(/\r?\n/).filter(Boolean).map((l) => l.split(' ').map((w) => String.fromCharCode(...w.split(',').map(Number))));
}
function inBash(commands) {
  const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
  const r = spawnSync(bash, ['-s'], { input: `node() { printf '%s\\n' "$@"; echo; }\n${commands.join('\n')}\n`, encoding: 'utf8', windowsHide: true });
  return r.stdout.split('\n\n').filter(Boolean).map((l) => l.split('\n'));
}
const SHELLS = [['Bash', inBash, false], ['PowerShell', inPowerShell, process.platform !== 'win32' && 'PowerShell is on Windows']];

for (const [shell, read, skip] of SHELLS) test(`${shell} reads the path of a tool's help example back whole`, { skip }, () => {
  const files = FOLDERS.map((f) => path.resolve('/', f, 'tool.mjs'));
  const commands = files.map((f) => helpText(pathToFileURL(f).href, 'node {script} --repo x').split('\n')[0]);
  assert.deepEqual(read(commands), files.map((f) => [slash(f), '--repo', 'x']), commands.join('\n'));
});

const tasks = FOLDERS.map((name) => {
  const repo = path.join(root, name, 'shop'), notes = path.join(root, name, 'notes');
  fs.mkdirSync(repo, { recursive: true });
  const r = spawnSync('git', ['-C', repo, 'init', '-q'], { cwd: root, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  writeTask(notes, { repo });
  setTaskDir(repo, notes);
  return { repo, notes };
});
for (const [shell, read, skip] of SHELLS) test(`${shell} reads the command a resumed task is told to run back whole`, { skip }, () => {
  const commands = tasks.map(({ repo }) => {
    const lines = resumeLines({ hook_event_name: 'SessionStart', source: 'resume' }, repo, 60000);
    return ((/^Run (node .*) now and follow it;/m.exec(lines.join('\n')) || [])[1]) || `no command: ${lines.join(' / ')}`;
  });
  assert.deepEqual(read(commands).map((w) => w.slice(1)), tasks.map((t) => ['next', '--repo', slash(t.repo), '--notes', slash(t.notes)]), commands.join('\n'));
});
