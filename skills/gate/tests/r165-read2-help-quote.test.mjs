import './safe-env.mjs';
// 2026-12-22 (second read of 1.6.5): "An installation under `C:/Users/O'Brien/` produces an invalid PowerShell example." The
// help's example is copied into Git Bash or into PowerShell, so the tool's path is written in a form both read the same.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { helpText } from '../scripts/help.mjs';

// The path of a tool in `folder`, and the word the help writes for it.
const wordOf = (folder) => {
  const file = path.resolve('/', folder, 'tool.mjs');
  return { full: file.replace(/\\/g, '/'), word: helpText(pathToFileURL(file).href, '{script}').split('\n')[0] };
};
const BOTH = ["O'Brien", 'O’Brien', "it's a 'test' (old) & more", 'R&D', 'my tools', 'a;b', '$HOME', '`x`', 'a$&b', "O'Brien $x"];

// 2026-12-22 (third read of 1.6.5): a path with an apostrophe and a `$` kept the form of Bash, which PowerShell refuses. It is
// written in parts now, and both shells read it back below.
test('a path with an apostrophe is in double quotes; one that also holds a $ is written in parts', () => {
  for (const folder of ["O'Brien", 'O’Brien']) { const { full, word } = wordOf(folder); assert.equal(word, `"${full}"`); }
  const { full, word } = wordOf("O'Brien $x");
  assert.equal(word, full.replace("'", () => `"'"`).replace(' $', () => "' $'"));
});

test('PowerShell reads the path back whole', { skip: process.platform !== 'win32' && 'PowerShell is on Windows' }, () => {
  const paths = BOTH.map(wordOf);
  // The command goes in as UTF-16 text in base64, so nothing but PowerShell reads its quotes; char codes come back.
  const script = paths.map(({ word }) => `(([char[]](Write-Output ${word}) | ForEach-Object { [int]$_ }) -join ',')`).join('\n');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { encoding: 'utf8', windowsHide: true });
  assert.deepEqual(r.stdout.trim().split(/\r?\n/).map((l) => String.fromCharCode(...l.split(',').map(Number))), paths.map((p) => p.full), r.stderr);
});

test('Bash reads the path back whole', () => {
  const paths = BOTH.map(wordOf);
  const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
  const r = spawnSync(bash, ['-s'], { input: paths.map(({ word }) => `printf '%s\\n' ${word}`).join('\n') + '\n', encoding: 'utf8', windowsHide: true });
  assert.deepEqual(r.stdout.trim().split('\n'), paths.map((p) => p.full), r.stderr);
});
