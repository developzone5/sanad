import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 25, review-brief follow-up): the review brief refuses a place closed only by a
// check line set aside for another PR of a split task, as places.mjs --check does. Temp folders only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { placesRefusal } from '../scripts/review-brief.mjs';
import { readPlaces } from '../scripts/places.mjs';
import { checkRows } from '../scripts/check-ticket-lines.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-brief-aside-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('[family 25] the review brief: a set-aside C number closes no place; a live one does', () => {
  const repo = path.join(root, 'repo');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  for (const f of ['a', 'b']) fs.writeFileSync(path.join(repo, 'src', `${f}.mjs`), 'export const dueLabel = 1;\n');
  const file = path.join(root, 'places.md');
  const write = (outcome) => fs.writeFileSync(file, ['# Places', '', `Repo: ${repo.replace(/\\/g, '/')}`, 'Names: dueLabel', '',
    `P1 · dueLabel · src/a.mjs · (file) · lines 1 → ${outcome}`, 'P2 · dueLabel · src/b.mjs · (file) · lines 1 → C1', ''].join('\n'));
  const checkText = '- [T1] one line of this PR\n- [set aside: PR 2 of 2] [T2] a line of the later PR\n';
  // Round 2 (family 23): the mark counts with the saved split that holds T2 for PR 2 (readSplit's shape).
  const aside = new Set(checkRows(checkText, { prs: 2, current: 1, lines: { T1: 1, T2: 2 } }).filter((r) => r.aside).map((r) => r.n));
  assert.deepEqual([...aside], [2]);
  write('C2');
  const refused = placesRefusal({ measured: 'small', list: readPlaces(file), file, checkCount: 2, repo, aside });
  assert.match(refused, /^places: 1 open place\(s\) in .* \(P1 — C2 is set aside for another PR of this split task/);
  write('C1');
  assert.equal(placesRefusal({ measured: 'small', list: readPlaces(file), file, checkCount: 2, repo, aside }), '');
});
