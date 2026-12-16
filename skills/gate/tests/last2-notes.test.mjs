import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as notes from '../scripts/notes.mjs';

// 2026-12-08 (owner, last fix part 2, B2, B3, B4; test 11 problems 10, 3, 11).
const here = path.dirname(fileURLToPath(import.meta.url));
const tool = path.join(here, '..', 'scripts', 'notes.mjs');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

// Test 11's two owner messages, as the host wrote them: a typed message at the plan stop, and a queued mid-turn message.
const PLAN = 'Before go, one line each: do the users Excel export still show a role in English when the page is Arabic? If yes, that is the same fault the ticket fixes, so they are fixed in this task with their tests, not left for the end list. Name the two outside items. Then start without waiting for me.';
const MID = 'Also fix the English "User" / "U" fallback in the top bar\'s name line in this task, with its test: it is English text in the Arabic top bar, the same fault. Name it in the plan\'s list of changes. Go.';
function session() {
  const file = path.join(tmp('last2-s-'), 's.jsonl');
  const rows = [
    { type: 'user', message: { role: 'user', content: PLAN }, timestamp: '2026-12-08T08:52:10.000Z' },
    { type: 'queue-operation', operation: 'enqueue', content: MID, timestamp: '2026-12-08T08:53:30.000Z' },
    { type: 'attachment', attachment: { type: 'queued_command', prompt: MID, commandMode: 'prompt', origin: { kind: 'human' }, humanTurn: true }, timestamp: '2026-12-08T08:53:30.100Z' },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'I will not use option B for the export.' }] }, timestamp: '2026-12-08T08:54:00.000Z' },
  ];
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return file;
}
const decide = (words, file) => {
  const dir = tmp('last2-n-');
  try { return { code: 0, out: execFileSync(process.execPath, [tool, 'decide', '--kind', 'design', '--words', words, '--notes', dir, '--transcript', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }; }
  catch (e) { return { code: e.status, out: String(e.stdout) + String(e.stderr) }; }
};

test('B3: decide takes whole sentences of the owner\'s plan-stop and mid-turn messages', () => {
  const file = session();
  const a = decide('If yes, that is the same fault the ticket fixes, so they are fixed in this task with their tests, not left for the end list.', file);
  assert.equal(a.code, 0, a.out);
  assert.match(a.out, /DECIDED: D\d+ · design/);
  assert.equal(decide('If yes, that is the same fault the ticket fixes, so they are fixed in this task with their tests, not left for the end list. ... Then start without waiting for me.', file).code, 0, '"..." skips sentences between');
  assert.equal(decide('Also fix the English "User" / "U" fallback in the top bar\'s name line in this task, with its test: it is English text in the Arabic top bar, the same fault.', file).code, 0, 'the queued mid-turn message');
});

test('B3: part of a sentence, the assistant\'s text, and sentences out of order are still refused', () => {
  const file = session();
  for (const words of ['so they are fixed in this task with their tests, not left for the end list',
    'I will not use option B for the export.',
    'Then start without waiting for me. ... If yes, that is the same fault the ticket fixes, so they are fixed in this task with their tests, not left for the end list.']) {
    const r = decide(words, file);
    assert.equal(r.code, 1, words);
    assert.match(r.out, /REFUSED/);
  }
  assert.equal(notes.wholeSentences('Do not use option B.', 'use option B.'), false);
});

function pinnedRepo({ touch }) {
  const repo = tmp('last2-r-');
  git(repo, 'init', '-q'); git(repo, 'config', 'user.email', 't@t'); git(repo, 'config', 'user.name', 't');
  fs.mkdirSync(path.join(repo, 'src'));
  const body = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);
  fs.writeFileSync(path.join(repo, 'src', 'Page.tsx'), body.join('\n') + '\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'a');
  const reviewed = git(repo, 'rev-parse', 'HEAD');
  body[touch - 1] = 'changed';
  fs.writeFileSync(path.join(repo, 'src', 'Page.tsx'), body.join('\n') + '\n');
  git(repo, 'commit', '-q', '-am', 'b');
  const checked = git(repo, 'rev-parse', 'HEAD');
  const dir = tmp('last2-p-');
  const old = new Date(Date.now() - 60000).toISOString();
  fs.writeFileSync(path.join(dir, 'review-pin.json'), JSON.stringify({ version: 1, pins: [{ kind: 'full', commit: reviewed, at: old }, { kind: 'recheck', commit: checked, at: old }] }));
  return { repo, dir };
}
const NOTE = { n: 2, text: 'Gap — src/Page.tsx:20 — translateRole is a copy of roleLabel' };

test('B2: a no-behavior fix closes only when the re-check passed and git shows the note\'s lines changed', () => {
  const { repo, dir } = pinnedRepo({ touch: 21 });
  assert.match(notes.noBehaviorWhy(dir, NOTE, repo), /re-check report is not saved/);
  fs.writeFileSync(path.join(dir, notes.RECHECK_REPORT), 'RECOMMEND: PASS\nNOTES: none\nEND NOTES\nN2 (fixed): translateRole calls roleLabel.\n');
  assert.equal(notes.noBehaviorWhy(dir, NOTE, repo), '');
  fs.writeFileSync(path.join(dir, notes.RECHECK_REPORT), 'RECOMMEND: FAIL\nNOTES:\nGap | src/Page.tsx:20 | N2 still a copy\nEND NOTES\n');
  assert.match(notes.noBehaviorWhy(dir, NOTE, repo), /RECOMMEND: PASS/);
  fs.writeFileSync(path.join(dir, notes.RECHECK_REPORT), 'RECOMMEND: PASS\nNOTES:\nGap | src/Page.tsx:20 | still a copy\nEND NOTES\n');
  assert.match(notes.noBehaviorWhy(dir, NOTE, repo), /raises NOTE 2/);
  const far = pinnedRepo({ touch: 35 });
  fs.writeFileSync(path.join(far.dir, notes.RECHECK_REPORT), 'RECOMMEND: PASS\nNOTES: none\nEND NOTES\n');
  assert.match(notes.noBehaviorWhy(far.dir, NOTE, far.repo), /git shows no change at src\/Page.tsx:20/);
  const pins = JSON.parse(fs.readFileSync(path.join(far.dir, 'review-pin.json'), 'utf8'));
  pins.pins.pop(); fs.writeFileSync(path.join(far.dir, 'review-pin.json'), JSON.stringify(pins));
  assert.match(notes.noBehaviorWhy(far.dir, NOTE, far.repo), /no re-check of the fix round/);
});

test('B2: judgeAnswers prints the no-behavior line', () => {
  const list = Object.assign([{ n: 2, kind: 'Gap', state: 'open', text: NOTE.text }], { source: 'reports', checked: false, scan: null, groups: [] });
  const r = notes.judgeAnswers(list, { fixed: [2], what: 'translateRole calls roleLabel; the copy is deleted', noBehavior: true });
  assert.deepEqual(r.lines.map((l) => l.line), ['NOTE 2: fixed, no behavior change — translateRole calls roleLabel; the copy is deleted']);
});

test('B4: the end list waits for the re-check after a fix; a done re-check asks it', async () => {
  const dir = tmp('last2-a-');
  const list = Object.assign([{ n: 1, kind: 'Bug', state: 'fixed', text: 'x' }, { n: 2, kind: 'Question', state: 'open', text: 'Ship the export too?' }], { scan: null });
  assert.deepEqual(await notes.owedBeforeAsk({ notesDir: dir, list }), ['the re-check']);
  const pinnedAt = new Date(Date.now() - 60000);
  fs.writeFileSync(path.join(dir, 'review-pin.json'), JSON.stringify({ pins: [{ kind: 'full', commit: 'a'.repeat(40) }, { kind: 'recheck', commit: 'b'.repeat(40), at: pinnedAt.toISOString() }] }));
  // Review by Codex (2026-12-08): with report files only, the pin alone is a re-check still running.
  assert.deepEqual(await notes.owedBeforeAsk({ notesDir: dir, list }), ['the re-check'], 'pinned, no saved report');
  const report = path.join(dir, notes.RECHECK_REPORT);
  fs.writeFileSync(report, 'RECOMMEND: PASS\nNOTES: none\nEND NOTES\n');
  const before = new Date(pinnedAt.getTime() - 60000);
  fs.utimesSync(report, before, before);
  assert.deepEqual(await notes.owedBeforeAsk({ notesDir: dir, list }), ['the re-check'], 'a report older than the pin');
  fs.utimesSync(report, new Date(), new Date());
  assert.deepEqual(await notes.owedBeforeAsk({ notesDir: dir, list }), [], 'the saved report after the pin');
  const unfixed = Object.assign([list[1]], { scan: null });
  assert.deepEqual(await notes.owedBeforeAsk({ notesDir: tmp('last2-b-'), list: unfixed }), [], 'no fix: no re-check is owed');
});

// Review by Codex (2026-12-08): before the re-check, `answer --no-behavior` cannot close the note, and the re-check must
// not wait for it: the answer records the note as waiting for the re-check (recheck-wait.json) and says so.
test('B2: before the re-check, a no-behavior answer records the note as waiting for the re-check', () => {
  const { repo, dir } = pinnedRepo({ touch: 21 });
  const pins = JSON.parse(fs.readFileSync(path.join(dir, 'review-pin.json'), 'utf8'));
  pins.pins.pop(); fs.writeFileSync(path.join(dir, 'review-pin.json'), JSON.stringify(pins));
  const report = path.join(dir, 'fresh-review.md');
  fs.writeFileSync(report, 'RECOMMEND: FAIL\n\nNOTES:\nGap | src/Page.tsx:20 | translateRole is a copy of roleLabel | one helper\nEND NOTES\n\nNOT VERIFIED: none\n');
  let out = '', code = 0;
  try { out = execFileSync(process.execPath, [tool, 'answer', '--fixed', 'N1', '--what', 'translateRole now calls roleLabel, no behavior change', '--no-behavior', '--notes', dir, '--repo', repo, '--reports', report], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (e) { code = e.status; out = String(e.stdout) + String(e.stderr); }
  assert.equal(code, 1, out);
  assert.match(out, /^WAITS FOR THE RE-CHECK: NOTE 1 — the proof and the re-check go on; once the re-check reports, run this answer again$/m, out);
  const wait = JSON.parse(fs.readFileSync(path.join(dir, notes.RECHECK_WAIT), 'utf8'));
  assert.deepEqual(wait.notes.map((w) => w.n), [1]);
});
