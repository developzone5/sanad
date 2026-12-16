import '../../../skills/gate/tests/safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 30, G3): `notes.mjs ask` wrote end-list.json `asked` (the end list was put to
// the owner) on a run whose OWNER LINES were not ready, so nothing had been sent, and a later note past the five was then
// treated as found after the end list. Only a run that printed ready OWNER LINES records the end list; a not-ready run
// records nothing. Every folder is a fresh temp one; no real session is read.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-asked-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const empty = fs.mkdtempSync(path.join(root, 'none-'));
const env = { ...process.env, SANAD_PROJECTS_DIR: empty, SANAD_CODEX_DIR: empty };
const cwd = fs.mkdtempSync(path.join(root, 'cwd-'));
const run = (args) => spawnSync(process.execPath, [path.join(scripts, 'notes.mjs'), ...args], { cwd, encoding: 'utf8', windowsHide: true, env });

test('[G3] a not-ready ask records nothing; the ask that prints ready owner lines records the end list', async () => {
  const report = path.join(root, 'codex-review.md');
  fs.writeFileSync(report, ['RECOMMEND: FAIL', '', 'NOTES (max 5):', 'Gap | src/a.ts:1 | input 1 | result 1', 'also: a padded role in the Excel export', 'END NOTES', ''].join('\n'));
  const notes = fs.mkdtempSync(path.join(root, 'notes-'));
  const endList = path.join(notes, 'end-list.json');
  const first = run(['ask', '--now', '--notes', notes, '--reports', report]);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stderr, /^OWNER LINES: not ready/m, first.stderr);
  assert.equal(fs.existsSync(endList), false, 'nothing was sent to the owner, so no end list is recorded as asked');
  // The plain lines written for the note (by its identity), the owner lines are ready and the end list is recorded.
  const { noteKey } = await import('../scripts/notes.mjs');
  const note = JSON.parse(run(['list', '--json', '--reports', report]).stdout).notes.find((n) => n.n === 2);
  fs.writeFileSync(path.join(notes, 'plain-findings.json'), JSON.stringify({ N2: { note: noteKey(note), happens: 'A role with spaces is exported with them', who: 'Schools that export roles', recommend: 'Leave it for a separate PR', why: 'it does not change what is saved', risk: 'none', yes: 'it goes to a later PR', no: 'I trim it in this PR' } }));
  const ready = run(['ask', '--now', '--notes', notes, '--reports', report]);
  assert.equal(ready.status, 0, ready.stderr);
  assert.match(ready.stdout, /^OWNER LINES: send the owner these lines/m, ready.stdout + ready.stderr);
  const record = JSON.parse(fs.readFileSync(endList, 'utf8'));
  // 2026-12-16 (Codex review PR 113, family 29, round 2): the asked note is saved with its identity (key).
  assert.deepEqual(record.asked[0].notes, [{ n: 2, key: noteKey(note), text: 'also: a padded role in the Excel export' }]);
});
