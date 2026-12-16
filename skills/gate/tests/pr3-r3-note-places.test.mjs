// Live try of PR 111 (2026-12-13): a reviewer note named two places ("[C2] at test/calc.test.js:17 repeats the
// assertion at test/calc.test.js:11 in [C1]"). The fix changed line 11, the re-check passed, yet
// `notes.mjs answer --fixed N --no-behavior` refused: it looked only near the note's first place (line 17), so the task
// could not close a fixed note and asked the owner.
import './safe-env.mjs';
import './neutral-git-config.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as notes from '../scripts/notes.mjs';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const gitIn = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

/** A repository whose reviewed commit and re-checked commit differ only at `changedLine` (1-based) of `file`. */
function pinned(file, changedLine) {
  const repo = tmp('pr3-r3-np-');
  gitIn(repo, 'init', '-q');
  fs.mkdirSync(path.join(repo, path.dirname(file)), { recursive: true });
  const body = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);
  fs.writeFileSync(path.join(repo, file), body.join('\n') + '\n');
  gitIn(repo, 'add', '.'); gitIn(repo, 'commit', '-q', '-m', 'a');
  const reviewed = gitIn(repo, 'rev-parse', 'HEAD');
  body[changedLine - 1] = 'the fix';
  fs.writeFileSync(path.join(repo, file), body.join('\n') + '\n');
  gitIn(repo, 'commit', '-q', '-am', 'b');
  const checked = gitIn(repo, 'rev-parse', 'HEAD');
  const dir = tmp('pr3-r3-np-notes-');
  const old = new Date(Date.now() - 60000).toISOString();
  fs.writeFileSync(path.join(dir, 'review-pin.json'), JSON.stringify({ version: 1, pins: [{ kind: 'full', commit: reviewed, at: old }, { kind: 'recheck', commit: checked, at: old }] }));
  fs.writeFileSync(path.join(dir, notes.RECHECK_REPORT), 'RECOMMEND: PASS\nNOTES:\nnone\nEND NOTES\n');
  return { repo, dir };
}

test('[r3 111 L1] a note that names a second place counts as fixed when the fix changed that second place', () => {
  const { repo, dir } = pinned('test/calc.test.js', 11);
  const note = { n: 3, text: 'Gap (HYGIENE) | test/calc.test.js:17 | `assert.equal(add(2, 3), 5)` in [C2] repeats the same assertion at test/calc.test.js:11 in [C1] | fix cost: remove one assertion' };
  assert.equal(notes.noBehaviorWhy(dir, note, repo), '');
});

test('[r3 111 L1] a second place in another file of the note counts too; a place nothing changed still refuses', () => {
  const { repo, dir } = pinned('src/b.js', 30);
  const named = { n: 1, text: 'Gap | src/a.js:5 | the same check as src/b.js:30 | one helper' };
  assert.equal(notes.noBehaviorWhy(dir, named, repo), '');
  const elsewhere = { n: 2, text: 'Gap | src/a.js:5 | the same check as src/b.js:10 | one helper' };
  assert.match(notes.noBehaviorWhy(dir, elsewhere, repo), /^git shows no change at src\/a\.js:5 /);
});
