import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 34 — broken record read): "a record that exists but does not parse is refused by
// name and left untouched, never read as empty; every write is temp file + rename (rests-on.mjs)." Item D17: an unparsable
// design-changes.json was read as an empty list and written over, so the earlier design changes were lost. Temp folders.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { recordDesignChange, designChangeLines, DESIGN_CHANGES_FILE } from '../scripts/rests-on.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-record-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const RESTS = '# What this change rests on\n- [rests on it] the queue keeps the job id | checked: a real job from the test queue\n';

test('[family 34, D17] an unparsable design-changes.json is refused by name and left as it was', () => {
  for (const bad of ['[{"what": "half writ', '{"not": "a list"}', '']) {
    const dir = fs.mkdtempSync(path.join(root, 'n-'));
    fs.writeFileSync(path.join(dir, 'rests-on.md'), RESTS);
    fs.writeFileSync(path.join(dir, DESIGN_CHANGES_FILE), bad);
    assert.throws(() => recordDesignChange(dir, { what: 'the job id moved to the header', line: '1' }), /design-changes\.json/, JSON.stringify(bad));
    assert.equal(fs.readFileSync(path.join(dir, DESIGN_CHANGES_FILE), 'utf8'), bad, 'untouched');
    const lines = designChangeLines(dir);
    assert.ok(lines.length === 1 && /design-changes\.json/.test(lines[0]), `the report names it, never reads it as none: ${lines.join(' / ')}`);
  }
});

test('[family 34, D17] a good record grows through a temp file and a rename; no temp file is left', () => {
  const dir = fs.mkdtempSync(path.join(root, 'ok-'));
  fs.writeFileSync(path.join(dir, 'rests-on.md'), RESTS);
  assert.equal(recordDesignChange(dir, { what: 'the job id moved to the header', line: '1' }), 1);
  assert.equal(recordDesignChange(dir, { what: 'the retry now waits for the lock', line: 'none' }), 2);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, DESIGN_CHANGES_FILE), 'utf8')).length, 2);
  assert.deepEqual(fs.readdirSync(dir).sort(), [DESIGN_CHANGES_FILE, 'rests-on.md']);
  assert.equal(designChangeLines(dir).length, 2);
  const src = fs.readFileSync(new URL('../scripts/rests-on.mjs', import.meta.url), 'utf8');
  assert.match(src, /renameSync/, 'the write is a temp file and a rename');
});
