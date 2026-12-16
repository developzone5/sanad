import './safe-env.mjs';
// 2026-12-16 (Codex recheck PR 113, family 34, round 2): "a history file with any entry that is not a valid object (the
// shape rests-on.mjs writes: at, what, line, lineText) stops with one line naming it as unreadable; it is never dropped
// silently and never written over." Item: rests-on.mjs:136 (design-changes.json `[null,{"line":2}]` read as no change).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { recordDesignChange, designChangeLines, DESIGN_CHANGES_FILE } from '../scripts/rests-on.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-r2-history-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const RESTS = '# What this change rests on\n- [rests on it] the queue keeps the job id | checked: a real job from the test queue\n';
const GOOD = { at: '2026-12-16T10:00:00.000Z', what: 'the job id moved to the header', line: 1, lineText: 'L1 x' };

test('[family 34, rests-on.mjs:136] an entry that is not a valid object stops the read with one line; nothing is dropped or written', () => {
  for (const list of [[null, { line: 2 }], [GOOD, null], [GOOD, 'text'], [GOOD, [1]], [{ ...GOOD, what: '' }], [{ ...GOOD, line: '1' }], [{ ...GOOD, line: -1 }], [{ ...GOOD, lineText: 3 }], [{ ...GOOD, at: 5 }]]) {
    const dir = fs.mkdtempSync(path.join(root, 'n-'));
    fs.writeFileSync(path.join(dir, 'rests-on.md'), RESTS);
    const raw = JSON.stringify(list);
    fs.writeFileSync(path.join(dir, DESIGN_CHANGES_FILE), raw);
    const lines = designChangeLines(dir);
    assert.equal(lines.length, 1, `${raw}: ${lines.join(' / ')}`);
    assert.match(lines[0], /design changes not read — .*design-changes\.json.*unreadable/, raw);
    assert.throws(() => recordDesignChange(dir, { what: 'the retry now waits for the lock', line: 'none' }), /design-changes\.json/, raw);
    assert.equal(fs.readFileSync(path.join(dir, DESIGN_CHANGES_FILE), 'utf8'), raw, 'left as it was');
  }
});

// Round 3 (rests-on.mjs:141): only the exact shape the tool writes counts; a contradictory entry is refused too.
test('[family 34, round 3, rests-on.mjs:141] an entry that is not exactly the written shape is refused', () => {
  for (const entry of [{ ...GOOD, line: 0, lineText: 'L1 queue dependency' }, { ...GOOD, line: 2 }, { ...GOOD, extra: 1 }, { ...GOOD, what: 'short' }, { ...GOOD, at: 'yesterday' }, { ...GOOD, what: ' the job id moved ' }]) {
    const dir = fs.mkdtempSync(path.join(root, 'r3-'));
    fs.writeFileSync(path.join(dir, 'rests-on.md'), RESTS);
    const raw = JSON.stringify([entry]);
    fs.writeFileSync(path.join(dir, DESIGN_CHANGES_FILE), raw);
    const lines = designChangeLines(dir);
    assert.equal(lines.length, 1, `${raw}: ${lines.join(' / ')}`);
    assert.match(lines[0], /design changes not read — .*unreadable/, raw);
  }
});

test('[family 34] entries of the written shape read as before', () => {
  const dir = fs.mkdtempSync(path.join(root, 'ok-'));
  fs.writeFileSync(path.join(dir, 'rests-on.md'), RESTS);
  assert.equal(recordDesignChange(dir, { what: 'the job id moved to the header', line: '1' }), 1);
  assert.equal(recordDesignChange(dir, { what: 'the retry now waits for the lock', line: 'none' }), 2);
  assert.equal(designChangeLines(dir).length, 2);
});
