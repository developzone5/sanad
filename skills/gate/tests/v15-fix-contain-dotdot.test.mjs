import '../../../skills/gate/tests/safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 37, F34): project-facts.mjs read a folder named "..cache" inside the repository
// as outside it (!rel.startsWith('..')), so a state folder set there was written into the repository. It uses the one
// containment helper now (browser-check.mjs `within`: only a first path part exactly ".." leaves the folder).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { insideRepo, refreshFacts } from '../scripts/project-facts.mjs';

const roots = [];
const tmp = (p) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p))); roots.push(d); return d; };
test.after(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); });
function repo() {
  const dir = tmp('dotdot-repo-');
  execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore', windowsHide: true });
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"x","scripts":{"test":"node --test"}}\n');
  return dir;
}

test('F34: within — only a first part exactly ".." leaves the folder', async () => {
  const { within } = await import('../scripts/browser-check.mjs');
  assert.equal(typeof within, 'function', 'browser-check.mjs exports within');
  const top = path.resolve(os.tmpdir(), 'outer');
  assert.equal(within(top, path.join(top, '..cache', 'x.json')), true);
  assert.equal(within(top, path.join(top, '..', 'x.json')), false);
  assert.equal(within(top, top), true);
});

test('F34: a folder named "..cache" inside the repository is inside it', () => {
  const top = repo();
  assert.equal(insideRepo(path.join(top, '..cache', 'facts.json'), top), true);
  assert.equal(insideRepo(path.join(top, '..', 'elsewhere', 'facts.json'), top), false);
  assert.equal(insideRepo(path.join(top, 'sub', 'facts.json'), top), true);
});

test('F34: a state folder named "..state" inside the repository gets no facts file', () => {
  const top = repo();
  const was = process.env.SANAD_STATE_DIR;
  process.env.SANAD_STATE_DIR = path.join(top, '..state');
  try {
    const r = refreshFacts({ repo: top });
    assert.equal(r.inside, true);
    assert.equal(r.saved, false);
    assert.equal(fs.existsSync(path.join(top, '..state')), false);
  } finally { process.env.SANAD_STATE_DIR = was; }
});
