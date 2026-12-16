// 2026-12-01: main's CI (the Windows runner) failed 7 gate tests that pass on the owner's PC.
// 1) The checkout wrote .md files with CRLF, so loop.md measured 14,096 bytes there and its 14,000-byte test failed.
// 2) A receipt keeps a folder's real path (C:/Users/runneradmin/...), the task the short spelling (C:/Users/RUNNER~1/...),
//    so "ready" found no focused receipt in the side's folder. A link to the folder is the same kind of pair.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sameFolder } from '../scripts/sanad.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-paths-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('a folder and a link to it are the same folder; another folder is not', () => {
  const real = path.join(root, 'web');
  fs.mkdirSync(real);
  const link = path.join(root, 'web-link');
  fs.symlinkSync(real, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(sameFolder(link, real), true, 'the real folders are compared');
  assert.equal(sameFolder(real + '/', real.replace(/\\/g, '/')), true);
  const other = path.join(root, 'api');
  fs.mkdirSync(other);
  assert.equal(sameFolder(other, real), false);
  assert.equal(sameFolder(path.join(root, 'gone'), real), false, 'a folder that does not exist is not another one');
});

test('Markdown files are checked out with LF everywhere, so the rule pages measure the same bytes on every machine', () => {
  // An installed plugin copy (no .git) may have no .gitattributes: there the repository's check is the one that counted.
  const file = path.join(here, '..', '..', '..', '.gitattributes');
  if (!fs.existsSync(path.join(here, '..', '..', '..', '.git')) && !fs.existsSync(file)) return;
  assert.match(fs.readFileSync(file, 'utf8'), /^\*\.md text eol=lf$/m);
});
