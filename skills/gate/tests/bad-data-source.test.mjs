// Owner rule (2026-11-29): a note about bad data must name where that data can really come from (the server, a saved
// session, user input). The note check refutes a bad-data note whose source does not exist, before any fix. Past the
// stop round, a bad-data note with no real source goes to the end list and opens no fix.
// Text only: the reviewer checklist, the loop's stop rule and the note checker of each engine say it. Read from the
// staged candidate when there is one, else from the repository, else from the installed copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const staged = path.resolve(here, '..', '..', '..', '..');
const candidate = fs.existsSync(path.join(staged, 'claude/skills/sanad/SKILL.md'));
const repoRoot = path.resolve(here, '..', '..', '..');
const repo = !candidate && fs.existsSync(path.join(repoRoot, 'codex', 'config.example.toml'));
const claudeRoot = candidate ? path.join(staged, 'claude') : repo ? repoRoot : path.join(os.homedir(), '.claude');
const codexRoot = candidate ? path.join(staged, 'codex') : repo ? path.join(repoRoot, 'codex') : path.join(os.homedir(), '.codex');
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8').replace(/\r\n/g, '\n');
const SOURCE = /must name where that data can really come from: the server, a saved session or user input\. When no such source exists \(the server type, the only writer or the input check shows the value can never be sent\), answer REFUTED with that file and line, before any fix\./;

test('a bad-data note names its real source in the reviewer checklist', () => {
  const list = read(claudeRoot, 'skills', 'sanad', 'reference', 'review-checklist.md');
  const item = list.split('\n').find((l) => l.startsWith('- `BAD DATA:`')) || '';
  assert.match(item, /A bad-data note names where that data can really come from \(the server, a saved session, user input\), with the file and line of that source; a value no real source can send is no note\./);
});

test('the note check of each engine refutes a bad-data note whose source does not exist, before any fix', (t) => {
  assert.match(read(claudeRoot, 'agents', 'note-checker.md'), SOURCE);
  const codex = path.join(codexRoot, 'agents', 'sanad-expert.toml');
  if (!fs.existsSync(codex)) { t.diagnostic(`no Codex roles here (${codexRoot}); the repository run checks them`); return; }
  assert.match(read(codex), /As the note check \(a prompt that starts "Seat: Note check" or "Check each K note"\)/);
  assert.match(read(codex), SOURCE);
});

test('past the stop round a bad-data note with no real source is no Bug, so it waits for the end list', () => {
  const loop = read(claudeRoot, 'skills', 'sanad', 'reference', 'loop.md');
  assert.match(loop, /\*\*Stop rule:\*\* past the stop round [^\n]*every new note but a Blocker or a Bug \(a ticket line not met is a Bug; a bad-data note with no real source is no Bug\) waits for the end list \(item 5\)/);
  assert.ok(Buffer.byteLength(loop) < 14000, `loop.md is ${Buffer.byteLength(loop)} bytes`);
});
