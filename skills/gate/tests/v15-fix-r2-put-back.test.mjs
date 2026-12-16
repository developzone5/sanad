import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113 round 2, family 9: F19, F22): a folder reached through a link is judged where it
// really is, and a put-back never writes a file the proof did not write (a manifest with no `wrote`: the proof stopped
// before its first write).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { insideRepo } from '../scripts/red-proof.mjs';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'red-proof.mjs');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-r2-put-back-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('[F19] a folder inside the repository that links to its parent is not inside', () => {
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  const link = path.join(repo, 'up');
  fs.symlinkSync(root, link, 'junction');
  assert.equal(insideRepo(repo, link), false);
  assert.equal(insideRepo(repo, repo), true);
  assert.equal(insideRepo(repo, path.join(repo, 'missing')), false, 'a folder that is not there is not inside');
});

test('[F22] --restore leaves a file the proof never wrote (no `wrote` in its manifest) as the user saved it', () => {
  const repo = path.join(root, 'repo2');
  fs.mkdirSync(repo, { recursive: true });
  const before = Buffer.from('before the proof\n');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'the user saved this\n');
  const dir = fs.mkdtempSync(path.join(root, 'backup-'));
  fs.writeFileSync(path.join(dir, 'file-0'), before);
  const sha = crypto.createHash('sha256').update(before).digest('hex');
  // Round 3 (Codex fred red-proof:1633): a manifest of this version says `v: 2`; one with no `v` is an older proof's, which
  // wrote no `wrote` at all, and is put back as that proof did (v15-fix-fred-red-proof.test.mjs).
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ repo, v: 2, files: [{ file: 'a.txt', existed: true, backup: 'file-0', sha }] }));
  const r = spawnSync(process.execPath, [script, '--restore', dir], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  assert.equal(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8'), 'the user saved this\n', r.stdout + r.stderr);
});
