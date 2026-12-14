// 2026-12-13 (Codex re-check r2 of PR 110, round 4 fix F6, and round 5 on the Claude log too): in a Codex or a Claude
// session a search row that only names a note's file:line does not place the note, so an owner "yes" typed before the
// note's own report row never answers it. Every log and folder here is a fake one in a temp folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as notesLib from '../scripts/notes.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-r4-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
let made = 0;
const fresh = (name) => fs.mkdtempSync(path.join(root, name + '-' + (++made) + '-'));

// Rows in the shapes of the Codex CLI, as pr2-r3-words-notes-backlog.test.mjs writes them.
function codexHome(repo, rows) {
  const home = fresh('codex');
  const dir = path.join(home, 'sessions', '2026', '12', '13');
  fs.mkdirSync(dir, { recursive: true });
  const meta = { type: 'session_meta', payload: { cwd: repo, source: 'cli' } };
  fs.writeFileSync(path.join(dir, 'rollout-2026-12-13T10-00-00-a.jsonl'), [meta, ...rows].map((r) => JSON.stringify(r)).join('\n') + '\n');
  return home;
}
const typed = (text) => ({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text }] } } });
const legacy = (message) => ({ type: 'event_msg', payload: { type: 'user_message', message } });
const agentSays = (text) => ({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] } });
const toolOut = (output) => ({ type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output } });
function withCodex(home, fn) {
  const keep = [process.env.SANAD_CODEX_DIR, process.env.SANAD_PROJECTS_DIR];
  process.env.SANAD_CODEX_DIR = home; process.env.SANAD_PROJECTS_DIR = fresh('no-claude');
  try { return fn(); } finally {
    if (keep[0] === undefined) delete process.env.SANAD_CODEX_DIR; else process.env.SANAD_CODEX_DIR = keep[0];
    if (keep[1] === undefined) delete process.env.SANAD_PROJECTS_DIR; else process.env.SANAD_PROJECTS_DIR = keep[1];
  }
}

test('[r4 110 F6] Codex session: a search row naming only the note\'s file:line does not place it; an earlier "yes" does not answer it', () => {
  const place = 'src/components/orders/OrderDetails.tsx:42';
  const search = toolOut(`${place}:  const total = order.items.reduce((s, i) => s + i.price, 0);\n${place.replace(':42', ':57')}:  return <Total value={total} />;`);
  const plain = agentSays(`NOTES (max 5):\nGap | ${place} | null input | crashes\nEND NOTES`);
  // The note as the scanner writes it (place — input — result), with a grade word in front, and with a grade bracket
  // (the block line writes it before the place: `Bug (CLIENT STATE) | <place> | …`).
  for (const [note, report] of [
    [`${place} — null input — crashes`, plain],
    [`Gap — ${place} — null input — crashes`, plain],
    [`(CLIENT STATE) ${place} — null input — crashes`, agentSays(`NOTES (max 5):\nBug (CLIENT STATE) | ${place} | null input | crashes\nEND NOTES`)],
  ]) {
    for (const user of [typed, legacy]) {
      const repo = fresh('repo');
      const before = codexHome(repo, [search, user('yes'), report]);
      withCodex(before, () => assert.equal(notesLib.ownerTyped('yes', { repo }, [note]), false, `"yes" typed after a search row and before the note: ${note}`));
      const words = 'keep it as it is, the null case is fine';
      const longBefore = codexHome(repo, [search, user(words), report, user('thanks')]);
      withCodex(longBefore, () => assert.equal(notesLib.ownerTyped(words, { repo }, [note]), false, 'long words typed before the note'));
      // Control: typed after the note's own report row, the answer counts.
      const after = codexHome(repo, [search, report, user('yes')]);
      withCodex(after, () => assert.equal(notesLib.ownerTyped('yes', { repo }, [note]), true, `"yes" typed after the note: ${note}`));
      const longAfter = codexHome(repo, [search, report, user(words)]);
      withCodex(longAfter, () => assert.equal(notesLib.ownerTyped(words, { repo }, [note]), true, 'long words typed after the note'));
      // A row that names only the place, with no report row at all: the order cannot be told, so the answer is refused.
      const searchOnly = codexHome(repo, [search, user('yes')]);
      withCodex(searchOnly, () => assert.equal(notesLib.ownerTyped('yes', { repo }, [note]), false, 'a search row alone never places the note'));
    }
  }
});

// ---- The Claude log (the sibling path): rows in the shapes the scanner reads, as pr2-codex-notes.test.mjs writes them.
const at = (n) => new Date(Date.UTC(2026, 11, 13, 9, 0, 0) + n * 1000).toISOString();
const msg = (role, content, n) => ({ type: role, message: { role, content }, timestamp: at(n) });
const userSays = (text, n) => ({ type: 'user', message: { role: 'user', content: text }, timestamp: at(n), origin: { kind: 'human' }, userType: 'external', promptId: 'p' + n });
const claudeLog = (entries) => {
  const file = path.join(fresh('log'), 'session.jsonl');
  fs.writeFileSync(file, entries.map((e) => JSON.stringify(e) + '\n').join(''));
  return file;
};

test('[r5 110 F6 claude] Claude session: a search row naming only the note\'s file:line does not place it; an earlier "yes" does not answer it', () => {
  const place = 'src/components/orders/OrderDetails.tsx:42';
  const search = [
    msg('assistant', [{ type: 'tool_use', id: 'g1', name: 'Grep', input: { pattern: 'total', path: 'src' } }], 1),
    msg('user', [{ type: 'tool_result', tool_use_id: 'g1', content: `${place}:  const total = order.items.reduce((s, i) => s + i.price, 0);`, is_error: false }], 2),
  ];
  for (const [note, line] of [
    [`${place} — null input — crashes`, `Gap | ${place} | null input | crashes`],
    [`(CLIENT STATE) ${place} — null input — crashes`, `Bug (CLIENT STATE) | ${place} | null input | crashes`],
  ]) {
    const report = (n) => msg('assistant', [{ type: 'text', text: `NOTES (max 5):\n${line}\nEND NOTES` }], n);
    const before = claudeLog([...search, userSays('yes', 3), report(4)]);
    assert.equal(notesLib.ownerTyped('yes', { transcript: before }, [note]), false, `"yes" typed after a search row and before the note: ${note}`);
    const words = 'keep it as it is, the null case is fine';
    const longBefore = claudeLog([...search, userSays(words, 3), report(4), userSays('thanks', 5)]);
    assert.equal(notesLib.ownerTyped(words, { transcript: longBefore }, [note]), false, 'long words typed before the note');
    // Control: typed after the note's own report row, the answer counts.
    const after = claudeLog([...search, report(3), userSays('yes', 4)]);
    assert.equal(notesLib.ownerTyped('yes', { transcript: after }, [note]), true, `"yes" typed after the note: ${note}`);
    const longAfter = claudeLog([...search, report(3), userSays(words, 4)]);
    assert.equal(notesLib.ownerTyped(words, { transcript: longAfter }, [note]), true, 'long words typed after the note');
  }
});
