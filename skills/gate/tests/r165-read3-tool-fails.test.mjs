import './safe-env.mjs';
import './neutral-git-config.mjs';
// 2026-12-22 (third read of 1.6.5): "With `--unhandled-rejections=warn`, an unreadable PR body can produce exit code zero."
// The shared start of the tools (is-main.mjs runMain) threw the error again, and Node then only printed it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = String(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read3-fails-'))));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const node = (...args) => spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', windowsHide: true });
const MODES = ['warn', 'warn-with-error-codes', 'none', 'strict', 'throw'];

test('a PR body that cannot be read is a failed check, whatever Node does with an unanswered error', () => {
  for (const mode of MODES) {
    const r = node(`--unhandled-rejections=${mode}`, path.join(scripts, 'check-pr-body.mjs'), root, '--repo', root);
    assert.notEqual(r.status, 0, `${mode}: ${r.stdout}${r.stderr}`);
    assert.doesNotMatch(r.stdout, /PR BODY: clean/);
  }
});

test('runMain: a tool\'s own answer to an error keeps its exit code, and one that names no code still fails', () => {
  const run = (failed) => node('--unhandled-rejections=warn', '--input-type=module', '-e',
    `import { runMain } from ${JSON.stringify(pathToFileURL(path.join(scripts, 'is-main.mjs')).href)};\nrunMain(async () => { throw new Error('no file'); }, ${failed});`).status;
  assert.deepEqual([run('() => { process.exitCode = 2; }'), run('() => {}'), run('undefined')], [2, 1, 1]);
});
