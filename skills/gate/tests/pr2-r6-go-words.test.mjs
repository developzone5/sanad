// 2026-12-13 (Codex re-check r2 of PR 110, round 5, F2 and F3; owner, PR 110 go words): "accept only a short fixed list of
// clear approvals as the owner's whole message, in English and Arabic. Any other wording is 'not sure': ask once more."
// F2: an unquoted --go hands the tool only its first word; the words after it are part of the owner's message, so they
// make the go "not sure" (nothing is dropped). F3: a finding whose text holds a tab is escaped in the saved JSON row; the
// order check compares decoded text, and when a finding's place in the log cannot be found for certain, an owner answer
// is refused (Claude and Codex logs alike). Every log, lines file and folder here is a fake one in a temp folder.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as linesLib from '../scripts/lines.mjs';
import * as notesLib from '../scripts/notes.mjs';

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-r6-go-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
const env = { ...process.env, SANAD_STATE_DIR: path.join(root, 'state'), GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_PROJECTS_DIR: path.join(root, 'no-claude'), SANAD_CODEX_DIR: path.join(root, 'no-codex') };
delete env.CLAUDE_CODE_SESSION_ID;
let made = 0;
const fresh = (name) => fs.mkdtempSync(path.join(root, name + '-' + (++made) + '-'));

// ---- F2: lines.mjs --drop with an unquoted --go (or --words): every word the owner gave reaches the check.
function linesFile() {
  const out = path.join(fresh('lines'), 'lines.md');
  const text = linesLib.renderLines(['Show the role in the page language.', 'Every other word is Arabic, so this looks broken.', 'Keep the old menu.']);
  fs.writeFileSync(out, text);
  return { out, text };
}
const lines = (args) => spawnSync(process.execPath, [path.join(scripts, 'lines.mjs'), ...args], { encoding: 'utf8', windowsHide: true, env });
const NOT_SURE = /not sure — ask the owner once more, with a plain yes/;
// 2026-12-16 (Codex review PR 113, family 28, wave 2): the plan's question saved with ask-yn in `folder`, then a session log
// where Sanad's message ends with it and the owner's whole reply is `go`. Returns the log's path.
const PLAN_Q = 'Go with this plan?';
// 2026-12-16 (Codex review PR 113, family 28, round 2): the question is saved for the plan (--for plan).
function planGoLog(folder, go) {
  const r = spawnSync(process.execPath, [path.join(scripts, 'notes.mjs'), 'ask-yn', '--question', PLAN_Q, '--for', 'plan', '--notes', folder], { encoding: 'utf8', windowsHide: true, env });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const after = Date.now() + 2000;
  const file = path.join(folder, 'plan-session.jsonl');
  fs.writeFileSync(file, [
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'T2: background, no check\n' + PLAN_Q }] }, timestamp: new Date(after).toISOString() },
    { type: 'user', message: { role: 'user', content: go }, timestamp: new Date(after + 1000).toISOString(), origin: { kind: 'human' }, userType: 'external', promptId: 'plan' },
  ].map((e) => JSON.stringify(e) + '\n').join(''));
  return file;
}

test('[r5 110 F2] an unquoted --go with more words than one approval is "not sure": nothing is dropped', () => {
  for (const words of [['اعتمد', 'مع', 'إبقاء', 'T2'], ['yes', 'but', 'keep', 'T2'], ['go', 'ahead', 'except', 'T2'], ['ok', 'no']]) {
    const { out, text } = linesFile();
    // The words after the go, before the next option, and also at the very end of the command.
    for (const args of [['--drop', 'T2', '--go', ...words, '--out', out], ['--drop', 'T2', '--out', out, '--go', ...words]]) {
      const r = lines(args);
      assert.equal(r.status, 2, `--go ${words.join(' ')} (unquoted) drops nothing: ${r.stdout}`);
      assert.match(r.stderr, NOT_SURE, `--go ${words.join(' ')} (unquoted) asks once more`);
      assert.equal(fs.readFileSync(out, 'utf8'), text, `--go ${words.join(' ')} (unquoted) left the lines file as it was`);
    }
  }
  // A stray word anywhere in the command (not only after --go) is part of no option: nothing is dropped either.
  const { out, text } = linesFile();
  const r = lines(['--drop', 'T2', 'keep', '--go', 'yes', '--out', out]);
  assert.equal(r.status, 2, `a stray word drops nothing: ${r.stdout}`);
  assert.match(r.stderr, NOT_SURE);
  assert.equal(fs.readFileSync(out, 'utf8'), text);
  // Control: one quoted approval (one argument) still drops the line; a one-word unquoted approval is one argument too.
  // 2026-12-16 (Codex review PR 113, family 28, wave 2): the approval counts only as the owner's whole newest message right
  // after Sanad's message whose last line is the plan's saved question (ask-yn): the control gives it that log.
  for (const go of ['اعتمد', 'yes', 'go ahead', 'نعم', 'موافق']) {
    const { out: o } = linesFile();
    const ok = lines(['--drop', 'T2', '--go', go, '--out', o, '--transcript', planGoLog(path.dirname(o), go)]);
    assert.equal(ok.status, 0, `--go "${go}" is a plain yes: ${ok.stderr}`);
    assert.match(fs.readFileSync(o, 'utf8'), /^T2\. \[dropped by the user: "background, no check; the owner's go on the plan: /m);
  }
});

test('[r5 110 F2 words] the sibling --words: unquoted words after it drop nothing (the owner\'s words are one quoted argument)', () => {
  const { out, text } = linesFile();
  // The first word alone is 8 characters or more, so no session check stops it: only the stray words can.
  const r = lines(['--drop', 'T2', '--words', 'background', 'only,', 'but', 'keep', 'T3', '--out', out]);
  assert.equal(r.status, 2, `unquoted --words drop nothing: ${r.stdout}`);
  assert.match(r.stderr, /quoted/, 'the refusal asks for the words as one quoted argument');
  assert.equal(fs.readFileSync(out, 'utf8'), text, 'the lines file is as it was');
});

// ---- F3: a finding with a tab in its text (escaped as \t in the saved JSON row).
const at = (n) => new Date(Date.UTC(2026, 11, 13, 9, 0, 0) + n * 1000).toISOString();
const msg = (role, content, n) => ({ type: role, message: { role, content }, timestamp: at(n) });
const userSays = (text, n) => ({ type: 'user', message: { role: 'user', content: text }, timestamp: at(n), origin: { kind: 'human' }, userType: 'external', promptId: 'p' + n });
const claudeLog = (entries) => {
  const file = path.join(fresh('log'), 'session.jsonl');
  fs.writeFileSync(file, entries.map((e) => JSON.stringify(e) + '\n').join(''));
  return file;
};
// The block line as the reviewer wrote it (a tab inside the input), and the note's text as the scanner keeps it
// (hooks/lib/transcript-scan.js blockNote: place — input — result, every run of spaces as one space).
const tabLine = 'Bug | src/orders/total.js:6 | null\tinput from the form | crashes the page';
const tabNote = 'src/orders/total.js:6 — null input from the form — crashes the page';

test('[r5 110 F3 claude] Claude log: a "yes" typed before a finding with a tab does not answer it; one typed after does', () => {
  const report = (n) => msg('assistant', [{ type: 'text', text: `NOTES (max 5):\n${tabLine}\nEND NOTES` }], n);
  const before = claudeLog([userSays('yes', 1), report(2)]);
  assert.match(fs.readFileSync(before, 'utf8'), /null\\tinput/, 'the saved row escapes the tab');
  assert.equal(notesLib.ownerTyped('yes', { transcript: before }, [tabNote]), false, '"yes" typed before the finding');
  const words = 'keep it as it is, the null case is fine';
  const longBefore = claudeLog([userSays(words, 1), report(2), userSays('thanks', 3)]);
  assert.equal(notesLib.ownerTyped(words, { transcript: longBefore }, [tabNote]), false, 'long words typed before the finding');
  // Control: typed after the finding's own report row, the answer counts.
  assert.equal(notesLib.ownerTyped('yes', { transcript: claudeLog([report(1), userSays('yes', 2)]) }, [tabNote]), true, '"yes" typed after the finding');
  assert.equal(notesLib.ownerTyped(words, { transcript: claudeLog([report(1), userSays(words, 2)]) }, [tabNote]), true, 'long words typed after the finding');
});

test('[r5 110 F3 unsure] Claude log: a finding whose place in the log cannot be found for certain refuses the owner\'s answer', () => {
  // The finding is in no row of this log: its order cannot be told.
  const missing = claudeLog([userSays('yes', 1), msg('assistant', [{ type: 'text', text: 'Working on it.' }], 2)]);
  assert.equal(notesLib.ownerTyped('yes', { transcript: missing }, [tabNote]), false, 'a finding not in the log: refused');
  const words = 'keep it as it is, the null case is fine';
  assert.equal(notesLib.ownerTyped(words, { transcript: claudeLog([userSays(words, 1)]) }, [tabNote]), false, 'long words, a finding not in the log: refused');
  // A finding too short to find in any log (no needle): refused, as the Codex path refuses it.
  const tiny = 'a.js — nul — bad';
  const log = claudeLog([msg('assistant', [{ type: 'text', text: 'NOTES (max 5):\nGap | a.js | nul | bad\nEND NOTES' }], 1), userSays('yes', 2)]);
  assert.equal(notesLib.ownerTyped('yes', { transcript: log }, [tiny]), false, 'a finding with no needle: refused');
  // Control: no finding to answer (a plain decision), the owner's whole newest message still counts.
  assert.equal(notesLib.ownerTyped('yes', { transcript: claudeLog([userSays('yes', 1)]) }, []), true, 'no finding: the newest "yes" counts');
});

// The Codex log (the sibling path): rows in the shapes of the Codex CLI, as pr2-r4-words-order.test.mjs writes them.
function codexHome(repo, rows) {
  const home = fresh('codex');
  const dir = path.join(home, 'sessions', '2026', '12', '13');
  fs.mkdirSync(dir, { recursive: true });
  const meta = { type: 'session_meta', payload: { cwd: repo, source: 'cli' } };
  fs.writeFileSync(path.join(dir, 'rollout-2026-12-13T10-00-00-a.jsonl'), [meta, ...rows].map((r) => JSON.stringify(r)).join('\n') + '\n');
  return home;
}
const typed = (text) => ({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text }] } } });
const agentSays = (text) => ({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] } });
function withCodex(home, fn) {
  const keep = [process.env.SANAD_CODEX_DIR, process.env.SANAD_PROJECTS_DIR];
  process.env.SANAD_CODEX_DIR = home; process.env.SANAD_PROJECTS_DIR = fresh('no-claude');
  try { return fn(); } finally {
    if (keep[0] === undefined) delete process.env.SANAD_CODEX_DIR; else process.env.SANAD_CODEX_DIR = keep[0];
    if (keep[1] === undefined) delete process.env.SANAD_PROJECTS_DIR; else process.env.SANAD_PROJECTS_DIR = keep[1];
  }
}

test('[r5 110 F3 codex] Codex log: the finding with a tab is found in its decoded row; only a "yes" after it counts', () => {
  const repo = fresh('repo');
  const report = agentSays(`NOTES (max 5):\n${tabLine}\nEND NOTES`);
  const after = codexHome(repo, [report, typed('yes')]);
  withCodex(after, () => assert.equal(notesLib.ownerTyped('yes', { repo }, [tabNote]), true, '"yes" typed after the finding counts'));
  const before = codexHome(repo, [typed('yes'), report]);
  withCodex(before, () => assert.equal(notesLib.ownerTyped('yes', { repo }, [tabNote]), false, '"yes" typed before the finding does not'));
  const missing = codexHome(repo, [typed('yes')]);
  withCodex(missing, () => assert.equal(notesLib.ownerTyped('yes', { repo }, [tabNote]), false, 'a finding not in the log: refused'));
});
