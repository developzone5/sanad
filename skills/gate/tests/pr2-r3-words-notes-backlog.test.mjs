// 2026-12-13 (Codex re-check r2 of PR 110, F8, F13, F14): only clear consent drops a ticket line; in a Codex session an
// owner reply counts only when typed after the note it answers; the backlog reads the checkout places with git once per
// operation. Every log, repository and folder here is a fake one in a temp folder.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { renderLines } from '../scripts/lines.mjs';
import * as notesLib from '../scripts/notes.mjs';
import * as backlog from '../scripts/backlog.mjs';

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-r3-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
const baseEnv = { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' };
delete baseEnv.CLAUDE_CODE_SESSION_ID;
let made = 0;
const fresh = (name) => fs.mkdtempSync(path.join(root, name + '-' + (++made) + '-'));

// ---- F8: the owner's go on the plan
function linesFile() {
  const out = path.join(fresh('lines'), 'lines.md');
  const text = renderLines(['Show the role in the page language.', 'Every other word is Arabic, so this looks broken.']);
  fs.writeFileSync(out, text);
  return { out, text };
}
const drop = (out, go, log = '') => spawnSync(process.execPath, [path.join(scripts, 'lines.mjs'), '--drop', 'T2', '--go', go, '--out', out, ...(log ? ['--transcript', log] : [])], { encoding: 'utf8', windowsHide: true, env: baseEnv });
// 2026-12-16 (Codex review PR 113, family 28, wave 2): a clear go drops the line only as the owner's whole newest message
// right after Sanad's message whose last line is the plan's saved question (ask-yn). The plan's question saved in `folder`,
// and a session log of that message and his reply `go`; returns the log's path.
const PLAN_Q = 'Go with this plan?';
// 2026-12-16 (Codex review PR 113, family 28, round 2): the question is saved for the plan (--for plan).
function planGoLog(folder, go) {
  const r = spawnSync(process.execPath, [path.join(scripts, 'notes.mjs'), 'ask-yn', '--question', PLAN_Q, '--for', 'plan', '--notes', folder], { encoding: 'utf8', windowsHide: true, env: baseEnv });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const after = Date.now() + 2000;
  const file = path.join(folder, 'plan-session.jsonl');
  fs.writeFileSync(file, [
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'T2: background, no check\n' + PLAN_Q }] }, timestamp: new Date(after).toISOString() },
    { type: 'user', message: { role: 'user', content: go }, timestamp: new Date(after + 1000).toISOString(), origin: { kind: 'human' }, userType: 'external', promptId: 'plan' },
  ].map((e) => JSON.stringify(e) + '\n').join(''));
  return file;
}

test('[r3 110 F8] "I am unable to approve", or a refusal or unsure wording beside a yes-phrase, never drops a ticket line; a clear yes still does', () => {
  const { out, text } = linesFile();
  for (const go of [
    'I am unable to approve',
    'No objections to the rest. I am unable to approve dropping T2.',
    'I am unable to say ok', 'ok, I can\'t approve T2', 'I cant approve', 'I won\'t approve it', 'I will not approve it',
    'I do not approve', 'approve? I don\'t think so', 'I disagree, ok', 'I refuse to approve', 'I reject this, ok', 'I am against it, ok',
    'maybe ok', 'ok if the tests pass', 'go ahead?', 'perhaps, go', 'yes, unless T2 matters', 'ok?',
    'لا', 'لست موافق', 'غير موافق', 'ما أوافق', 'ماني موافق', 'أرفض، تم', 'ربما موافق', 'موافق؟', 'تم إذا نجحت الاختبارات',
  ]) {
    const r = drop(out, go);
    assert.equal(r.status, 2, `--go "${go}" must be refused: ${r.stdout}`);
    // 2026-12-13 (owner, PR 110 go words): outside the fixed approvals the go is "not sure", not read as a no.
    assert.match(r.stderr, /not sure — ask the owner once more/, `--go "${go}" asks once more`);
    assert.equal(fs.readFileSync(out, 'utf8'), text, `--go "${go}" left the lines file as it was`);
  }
  // 2026-12-13 (owner, PR 110 go words): yes-phrases in a sentence ("موافق على ما سبق", "No objections, go ahead", "why
  // not? go") are "not sure" now; a whole-message approval from the fixed list still drops the line.
  for (const go of ['موافق على ما سبق', 'No objections, go ahead', 'why not? go']) {
    const { out, text } = linesFile();
    const r = drop(out, go);
    assert.equal(r.status, 2, `--go "${go}" drops nothing: ${r.stdout}`);
    assert.match(r.stderr, /not sure — ask the owner once more/, `--go "${go}" asks once more`);
    assert.equal(fs.readFileSync(out, 'utf8'), text, `--go "${go}" left the lines file as it was`);
  }
  // 2026-12-16 (owner, 1.5.0 item 29, restored): his whole message drops it, an end mark aside ("Go.", "تم،").
  for (const go of ['yes', 'ok', 'approved', 'go ahead', 'Go', 'تم', 'Go.', 'تم،']) {
    const { out } = linesFile();
    const r = drop(out, go, planGoLog(path.dirname(out), go));
    assert.equal(r.status, 0, `--go "${go}" is a clear go: ${r.stderr}`);
    assert.match(fs.readFileSync(out, 'utf8'), /^T2\. \[dropped by the user: "background, no check; the owner's go on the plan: /m);
  }
});

// ---- F13: Codex session order (rows in the shapes of the Codex CLI, as notes-owner-words.test.mjs writes them)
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

test('[r3 110 F13] Codex session: a "yes" typed before a later note does not answer it; after the note it does', () => {
  assert.equal(typeof notesLib.ownerTyped, 'function');
  const note = 'Gap — a.js:6 — null input — crashes';
  const longNote = 'Bug — orders.js:41 — the total is rounded before the discount is applied';
  for (const [n, report] of [
    [note, 'NOTES (max 5):\nGap | a.js:6 | null input | crashes\nEND NOTES'],
    [longNote, 'NOTES (max 5):\nBug | orders.js:41 | the total is rounded before the discount is applied\nEND NOTES'],
  ]) {
    for (const shape of [agentSays, toolOut]) {
      for (const user of [typed, legacy]) {
        const repo = fresh('repo');
        const before = codexHome(repo, [user('yes'), shape(report)]);
        withCodex(before, () => assert.equal(notesLib.ownerTyped('yes', { repo }, [n]), false, `typed before the note: ${n}`));
        const after = codexHome(repo, [shape(report), user('yes')]);
        withCodex(after, () => assert.equal(notesLib.ownerTyped('yes', { repo }, [n]), true, `typed after the note: ${n}`));
        // Longer words (not WHOLE_MESSAGE) too: only a message typed after the note.
        const words = 'keep it as it is, the null case is fine';
        const longBefore = codexHome(repo, [user(words), shape(report), user('thanks')]);
        withCodex(longBefore, () => assert.equal(notesLib.ownerTyped(words, { repo }, [n]), false, 'long words typed before the note'));
        const longAfter = codexHome(repo, [shape(report), user(words)]);
        withCodex(longAfter, () => assert.equal(notesLib.ownerTyped(words, { repo }, [n]), true, 'long words typed after the note'));
      }
    }
  }
});

test('[r3 110 F13] Codex session: when the order cannot be told (the note is in no row), the answer is refused; no note keeps the old reading', () => {
  const repo = fresh('repo');
  const home = codexHome(repo, [agentSays('the review is done'), typed('yes')]);
  withCodex(home, () => {
    assert.equal(notesLib.ownerTyped('yes', { repo }, ['Gap — a.js:6 — null input — crashes']), false, 'a note not in the log: refused');
    assert.equal(notesLib.ownerTyped('yes', { repo }, []), true, 'with no note to follow, the newest message counts as before');
  });
});

// ---- F14: git calls of one backlog operation
function repoWith() {
  const repo = fresh('repo');
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env: baseEnv }).trim();
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
  fs.writeFileSync(path.join(repo, 'a.mjs'), 'export const a = 1;\n');
  git('add', '-A'); git('commit', '-qm', 'one');
  return repo;
}
// Counts the git commands started while fn runs (backlog.mjs starts git with execFileSync).
function gitCalls(fn) {
  const cp = createRequire(import.meta.url)('node:child_process');
  const real = cp.execFileSync;
  let count = 0;
  cp.execFileSync = function counted(file, ...rest) { if (file === 'git') count++; return real.call(this, file, ...rest); };
  syncBuiltinESMExports();
  try { fn(); } finally { cp.execFileSync = real; syncBuiltinESMExports(); }
  return count;
}

test('[r3 110 F14] one backlog operation reads the checkout places with git once (3 git calls), and each check stays as strict', () => {
  assert.equal(typeof backlog.main, 'function');
  const repo = repoWith();
  const env = { ...baseEnv, SANAD_STATE_DIR: fresh('state') };
  const quiet = () => {};
  const counts = {
    path: gitCalls(() => backlog.main(['path', '--repo', repo], quiet, env)),
    add: gitCalls(() => backlog.main(['add', '--repo', repo, '--item', 'x.js:1 — a slow export'], quiet, env)),
    show: gitCalls(() => backlog.main(['show', '--repo', repo], quiet, env)),
    close: gitCalls(() => backlog.main(['close', '--repo', repo, '--item', 'x.js:1 — a slow export'], quiet, env)),
    addCall: gitCalls(() => backlog.addToBacklog(repo, ['y.js:2 — a missing index'], env)),
    closeCall: gitCalls(() => backlog.closeInBacklog(repo, 'y.js:2 — a missing index', 'fixed', env)),
  };
  for (const [op, n] of Object.entries(counts)) assert.ok(n <= 3, `${op}: ${n} git calls; the places are read once (3 calls)`);
  assert.match(fs.readFileSync(backlog.backlogFile(repo, env), 'utf8'), /^- \d{4}-\d{2}-\d{2} · x\.js:1 — a slow export · status: closed$/m);
  // Still as strict: a state folder inside the repository, or inside a linked work tree, is refused.
  assert.throws(() => backlog.main(['path', '--repo', repo], quiet, { ...baseEnv, SANAD_STATE_DIR: path.join(repo, '.state') }), /inside the repository/);
  const tree = path.join(fresh('wt'), 'tree');
  execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', 'side', tree], { encoding: 'utf8', windowsHide: true, env: baseEnv });
  assert.throws(() => backlog.addToBacklog(repo, ['z'], { ...baseEnv, SANAD_STATE_DIR: path.join(tree, 'st') }), /inside the repository/);
  assert.throws(() => backlog.main(['add', '--repo', tree, '--item', 'z'], quiet, { ...baseEnv, SANAD_STATE_DIR: path.join(repo, 'st') }), /inside the repository/);
  // A work tree shares the main checkout's file.
  assert.equal(backlog.backlogFile(tree, env), backlog.backlogFile(repo, env));
});
