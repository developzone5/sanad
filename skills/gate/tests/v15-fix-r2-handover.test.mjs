import './safe-env.mjs';
// 2026-12-16 (Codex recheck PR 113, family 26, round 2): "the handover reads only the fields it knows (id, kind, words,
// question, as notes-dir.mjs addDecision writes them); a decision record of an unknown shape stops the handover with one
// line naming the file, never dropped silently." Item: split.mjs:319 (a decision saved with ownerWords instead of words
// was left out of the owner's rules with no word). A temp repository and notes folder only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SPLIT = path.join(here, '..', 'scripts', 'split.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-r2-handover-'))).replace(/\\/g, '/');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
fs.writeFileSync(`${root}/gitconfig`, '[user]\n\tname = t\n\temail = t@e.x\n[core]\n\tautocrlf = false\n');
const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: `${root}/gitconfig`, SANAD_STATE_DIR: `${root}/state` };
const split = (...a) => spawnSync(process.execPath, [SPLIT, ...a], { encoding: 'utf8', env, windowsHide: true });
const repo = `${root}/shop`;
fs.mkdirSync(repo, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: repo, env, windowsHide: true });
let n = 0;
function notesWith(decisions) {
  const notes = `${root}/notes-${++n}`;
  fs.mkdirSync(notes, { recursive: true });
  fs.writeFileSync(`${notes}/lines.md`, 'T1. An order with no due date shows "No date".\nT2. The order list is sorted by the due date.\n');
  assert.equal(split('--notes', notes, '--prs', '2', '--current', '1', '--lines', '1=T1;2=T2').status, 0);
  fs.writeFileSync(`${notes}/decisions.json`, JSON.stringify({ version: 1, decisions }));
  return notes;
}
const GOOD = { id: 'D1', kind: 'design', question: 'one table or two', words: 'keep one table for both lists', source: 'session', notes: [], at: '2026-12-16T10:00:00.000Z' };

test('[family 26, split.mjs:319] a decision of an unknown shape stops the handover with one line naming the file', () => {
  for (const bad of [{ ...GOOD, words: undefined, ownerWords: 'keep one table for both lists' }, null, 'text', { ...GOOD, kind: 7 }, { ...GOOD, id: 3 }, { ...GOOD, question: ['x'] },
    // Round 3 (split.mjs:329): blank words with the owner's words in another key are refused, never dropped.
    { ...GOOD, words: ' ', ownerWords: 'keep two tables' }]) {
    const notes = notesWith([GOOD, bad]);
    const r = split('--handover', '--notes', notes, '--repo', repo);
    assert.notEqual(r.status, 0, `${JSON.stringify(bad)}: ${r.stdout}`);
    assert.match(r.stderr, /decisions\.json/, JSON.stringify(bad));
    assert.equal(fs.existsSync(`${notes}/handover.md`), false, 'no handover written');
  }
});

test('[family 26] decisions of the written shape are listed as before', () => {
  const notes = notesWith([GOOD, { ...GOOD, id: 'D2', kind: 'mine', words: 'my own pick' }]);
  const r = split('--handover', '--notes', notes, '--repo', repo);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const text = fs.readFileSync(`${notes}/handover.md`, 'utf8');
  assert.match(text, /^- D1 \(design\): "keep one table for both lists" — asked: one table or two$/m, text);
  assert.doesNotMatch(text, /my own pick/);
});
