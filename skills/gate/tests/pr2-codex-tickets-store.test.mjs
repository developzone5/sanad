// 2026-12-12 (Codex review PR 110 F5, F17, F18, F19, F20, F25): a negative go never drops a ticket line; the linked-ticket
// check reads the lines file lines.mjs writes; the learnings store and the backlog never write inside any checkout of the
// repository (real paths, only a path part exactly ".." is outside); a backlog item is done only by its status part.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { renderLines } from '../scripts/lines.mjs';
import { linkedTickets } from '../scripts/linked-tickets.mjs';
import { addLearning } from '../scripts/learnings.mjs';
import { addToBacklog, backlogFile } from '../scripts/backlog.mjs';
import { outsideItems, decidedItems } from '../scripts/review-brief.mjs';

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-codex-ts-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
const baseEnv = { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' };
delete baseEnv.CLAUDE_CODE_SESSION_ID;
let n = 0;
const fresh = (name) => fs.mkdtempSync(path.join(root, name + '-' + (++n) + '-'));
function repoWith(env = baseEnv) {
  const repo = fresh('repo');
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env }).trim();
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'core.autocrlf', 'false');
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'a.mjs'), 'export const a = 1;\n');
  git('add', '-A'); git('commit', '-qm', 'one');
  return { repo, git };
}
// A folder link that needs no admin right on Windows (a junction).
const linkDir = (target, link) => fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');

test('[codex 110 F5] a negative go ("غير موافق", "لا أوافق", "not ok", "no") never drops a ticket line; a plain go still does', () => {
  const dir = fresh('lines');
  const out = path.join(dir, 'lines.md');
  const text = renderLines(['Show the role in the page language.', 'Every other word is Arabic, so this looks broken.']);
  fs.writeFileSync(out, text);
  const run = (go) => spawnSync(process.execPath, [path.join(scripts, 'lines.mjs'), '--drop', 'T2', '--go', go, '--out', out], { encoding: 'utf8', windowsHide: true, env: baseEnv });
  for (const go of ['غير موافق', 'لا أوافق', 'not ok', 'no', 'No, not ok', "don't go yet", 'ok, wait', 'ولا موافق']) {
    const r = run(go);
    assert.equal(r.status, 2, `--go "${go}" must be refused: ${r.stdout}`);
    assert.equal(fs.readFileSync(out, 'utf8'), text, `--go "${go}" left the lines file as it was`);
  }
  // 2026-12-16 (Codex review PR 113, family 28, wave 2): a plain go drops the line only as the owner's whole newest
  // message, right after Sanad's message whose last line is the plan's saved question (ask-yn). Alone it is NOT SURE.
  const alone = run('موافق');
  assert.equal(alone.status, 2, alone.stdout + alone.stderr);
  assert.match(alone.stderr, /NOT SURE/);
  assert.equal(fs.readFileSync(out, 'utf8'), text);
  const PLAN_Q = 'Go with this plan?';
  // 2026-12-16 (Codex review PR 113, family 28, round 2): the plan's question is saved for the plan (--for plan).
  const asked = spawnSync(process.execPath, [path.join(scripts, 'notes.mjs'), 'ask-yn', '--question', PLAN_Q, '--for', 'plan', '--notes', dir], { encoding: 'utf8', windowsHide: true, env: baseEnv });
  assert.equal(asked.status, 0, asked.stdout + asked.stderr);
  const after = Date.now() + 2000;
  const log = path.join(dir, 'session.jsonl');
  fs.writeFileSync(log, [
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'T2: background, no check\n' + PLAN_Q }] }, timestamp: new Date(after).toISOString() },
    { type: 'user', message: { role: 'user', content: 'موافق' }, timestamp: new Date(after + 1000).toISOString(), origin: { kind: 'human' }, userType: 'external', promptId: 'p1' },
  ].map((e) => JSON.stringify(e) + '\n').join(''));
  const yes = spawnSync(process.execPath, [path.join(scripts, 'lines.mjs'), '--drop', 'T2', '--go', 'موافق', '--out', out, '--transcript', log], { encoding: 'utf8', windowsHide: true, env: baseEnv });
  assert.equal(yes.status, 0, yes.stderr);
  assert.match(fs.readFileSync(out, 'utf8'), /^T2\. \[dropped by the user: "background, no check; the owner's go on the plan: موافق"\]/m);
});

test('[codex 110 F17] a lines file as lines.mjs writes it ("T1. …") is read: a quoted text it shares with a linked ticket is a clash', () => {
  const ticketText = 'ABC-1 Show "No date" when the due date is empty\nRelated: ABC-2 must also show "No date"\n';
  const linesText = renderLines(['ABC-1 Show "No date" when the due date is empty', 'Related: ABC-2 must also show "No date"']);
  assert.match(linesText, /^T1\. ABC-1 Show "No date"/m, 'the fixture is the generated format');
  const r = linkedTickets({ ticketText, linesText });
  assert.deepEqual(r.own, ['ABC-1']);
  const abc2 = r.linked.find((l) => l.id === 'ABC-2');
  assert.ok(abc2, JSON.stringify(r));
  assert.deepEqual(abc2.clashes.map((c) => [c.what, c.why]), [['"No date"', 'as ticket line T1 does']]);
});

test('[codex 110 F18] the learnings store is refused inside the main checkout when the command runs in a linked worktree', () => {
  const { repo, git } = repoWith();
  const tree = path.join(fresh('wt'), 'fix');
  git('worktree', 'add', '-q', '-b', 'fix', tree);
  const before = process.env.SANAD_STATE_DIR;
  const state = path.join(repo, '.state');
  process.env.SANAD_STATE_DIR = state;
  try {
    assert.throws(() => addLearning({ repo: tree, file: 'src/a.mjs', text: 'a is one' }), /would be inside the repository/);
    assert.equal(fs.existsSync(state), false, 'nothing is written inside the main checkout');
    // And the other way: a state folder inside the linked worktree, the command run from the main checkout.
    process.env.SANAD_STATE_DIR = path.join(tree, '.state');
    assert.throws(() => addLearning({ repo, file: 'src/a.mjs', text: 'a is one' }), /would be inside the repository/);
    assert.equal(fs.existsSync(path.join(tree, '.state')), false);
  } finally {
    if (before === undefined) delete process.env.SANAD_STATE_DIR; else process.env.SANAD_STATE_DIR = before;
  }
});

test('[codex 110 F19] a state folder in a repository subfolder named "..cache" is inside the repository: the backlog is refused', () => {
  const { repo } = repoWith();
  const env = { ...baseEnv, SANAD_STATE_DIR: path.join(repo, '..cache') };
  assert.throws(() => addToBacklog(repo, ['x.js:1 — a slow export'], env), /is inside the repository/);
  assert.equal(fs.existsSync(path.join(repo, '..cache')), false, 'nothing is written');
  const cli = spawnSync(process.execPath, [path.join(scripts, 'backlog.mjs'), 'add', '--repo', repo, '--item', 'x'], { encoding: 'utf8', windowsHide: true, env });
  assert.equal(cli.status, 2, cli.stdout);
  assert.equal(fs.existsSync(path.join(repo, '..cache')), false);
  // A folder next to the repository whose name starts with two dots stays outside it.
  const beside = { ...baseEnv, SANAD_STATE_DIR: path.join(fresh('beside'), '..cache') };
  assert.deepEqual(addToBacklog(repo, ['x'], beside).added, ['x']);
});

test('[codex 110 F20] an outside state folder whose backlog subfolder links into the repository is refused; nothing is written there', () => {
  const { repo, git } = repoWith();
  fs.mkdirSync(path.join(repo, 'docs'));
  const state = fresh('state');
  linkDir(path.join(repo, 'docs'), path.join(state, 'backlog'));
  const env = { ...baseEnv, SANAD_STATE_DIR: state };
  assert.throws(() => addToBacklog(repo, ['x.js:1 — a slow export'], env), /inside the repository/);
  assert.deepEqual(fs.readdirSync(path.join(repo, 'docs')), [], 'nothing is written in docs/');
  // The same through a linked worktree, and through a link that points into the worktree.
  const tree = path.join(fresh('wt'), 'fix');
  git('worktree', 'add', '-q', '-b', 'fix', tree);
  fs.mkdirSync(path.join(tree, 'docs'));
  const state2 = fresh('state');
  linkDir(path.join(tree, 'docs'), path.join(state2, 'backlog'));
  assert.throws(() => addToBacklog(repo, ['x'], { ...baseEnv, SANAD_STATE_DIR: state2 }), /inside the repository/);
  assert.deepEqual(fs.readdirSync(path.join(tree, 'docs')), []);
});

test('[codex 110 F25] a backlog item is done only by the status part backlog.mjs close writes, never by a word in its text', () => {
  const env = { ...baseEnv, SANAD_STATE_DIR: fresh('state') };
  const { repo } = repoWith(env);
  addToBacklog(repo, ['Wrong total for CLOSED orders', 'The export pads the role', 'A FIXED width column'], env, new Date('2026-12-12T10:00:00Z'));
  const close = spawnSync(process.execPath, [path.join(scripts, 'backlog.mjs'), 'close', '--repo', repo, '--item', 'the export pads the role'], { encoding: 'utf8', windowsHide: true, env });
  assert.equal(close.status, 0, close.stdout + close.stderr);
  const text = fs.readFileSync(backlogFile(repo, env), 'utf8');
  assert.match(text, /^- 2026-12-12 · The export pads the role · status: closed$/m);
  assert.deepEqual(decidedItems(text, { backlog: true }), ['The export pads the role']);
  assert.deepEqual(outsideItems(text, { backlog: true }).map((i) => i.what), ['Wrong total for CLOSED orders', 'A FIXED width column']);
  // Re-adding a closed item does not add it twice.
  assert.deepEqual(addToBacklog(repo, ['the export pads the role'], env).added, []);
});
