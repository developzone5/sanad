// 2026-12-12 (Codex review PR 109, F26 and F27; PR 109 item 8: a ticket ID is asked for only when the task's ticket text
// holds one). F26: pre-review --notes A did not give A to the commit check, so A's ticket was never asked for. F27: a kept
// pass of the commit check stayed valid after the task's ticket (outside the repository) gained an ID. Every repository,
// notes folder and state folder here is the test's own temp folder.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr1-codex-pre-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
// The task pointers and kept passes live in this test's state folder; the owner's git config is not read.
process.env.SANAD_STATE_DIR = path.join(root, 'state');
const emptyConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, '');
process.env.GIT_CONFIG_GLOBAL = emptyConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';
const { planChecks, preReview } = await import('../scripts/pre-review.mjs');

// A repository on a task branch with one commit whose subject names no ticket.
function repoWith(subject) {
  const repo = fs.mkdtempSync(path.join(root, 'repo-'));
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'F'); git('config', 'user.email', 'f@example.invalid'); git('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n'); git('add', 'base.txt'); git('commit', '-qm', 'chore: base');
  git('switch', '-q', '-c', 'fix/x');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n'); git('add', 'a.txt'); git('commit', '-qm', subject);
  return repo;
}
function notesWith(files) {
  const notes = fs.mkdtempSync(path.join(root, 'notes-'));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(notes, name), text);
  return notes;
}

test('[codex 109 F26] the commit check reads the notes folder pre-review was given', () => {
  const repo = repoWith('fix: clear the filter');
  // The work tree's task pointer is not set: only --notes names the task.
  const notes = notesWith({ 'ticket-text.md': 'ABC-123: the filter forgets the second click.\n' });
  const { checks } = planChecks({ repo, base: 'main', notes, remote: null });
  const commits = checks.find((c) => c.name === 'commits');
  assert.ok(commits, 'the commit check is planned');
  const r = spawnSync(commits.cmd, commits.args, { cwd: commits.cwd, encoding: 'utf8', windowsHide: true, env: process.env });
  assert.equal(r.status, 1, 'a subject without the task\'s ticket ID fails: ' + r.stdout + r.stderr);
  assert.match(r.stdout, /ABC-123/, 'the problem names the ticket of the notes folder');
  // No notes folder given: nothing changes (the check reads the work tree's own task pointer).
  const plain = planChecks({ repo, base: 'main', remote: null }).checks.find((c) => c.name === 'commits');
  assert.equal(plain.args.includes('--notes'), false);
});

test('[codex 109 F27] a kept commit-check pass is not read after the task\'s ticket gains an ID, and is read while it does not', async () => {
  const repo = repoWith('fix: clear the filter');
  const notes = notesWith({ 'ticket-text.md': 'The filter forgets the second click.\n' });
  const ran = [];
  const run = (c) => { ran.push(c.name); return Promise.resolve({ ...c, code: 0, out: '', ms: 1 }); };
  const hold = () => ({ limit: { mode: 'one' }, held: 'none' });
  const once = async () => { ran.length = 0; await preReview({ repo, base: 'main', node: process.execPath, remote: null, notes, run, hold }); return ran.filter((n) => n === 'commits').length; };
  assert.equal(await once(), 1, 'the first run runs the commit check');
  assert.equal(await once(), 0, 'the same code and the same ticket: the kept pass is read');
  // The ticket text, outside the repository, now names ABC-123: the subject must name it, so the check runs again.
  fs.writeFileSync(path.join(notes, 'ticket-text.md'), 'ABC-123: the filter forgets the second click.\n');
  assert.equal(await once(), 1, 'a new ticket ID runs the commit check again');
  assert.equal(await once(), 0, 'and its new pass is kept');
});

test('[recheck 109 F27] the saved whole pre-review run does not count after the task\'s ticket text changed', async () => {
  const cache = await import('../scripts/pre-review-cache.mjs');
  const repo = repoWith('fix: clear the filter');
  // The ticket text in the notes folder, and a second task whose task.json names a ticket file outside it.
  const external = path.join(fs.mkdtempSync(path.join(root, 'ticket-')), 'ticket.md');
  fs.writeFileSync(external, 'The export drops the last row.\n');
  const cases = [
    { notes: notesWith({ 'ticket-text.md': 'The filter forgets the second click.\n', 'task.json': '{}\n' }), file: (n) => path.join(n, 'ticket-text.md') },
    { notes: notesWith({ 'task.json': JSON.stringify({ ticket: external }) + '\n' }), file: () => external },
  ];
  const run = (c) => Promise.resolve({ ...c, code: 0, out: '', ms: 1 });
  const hold = () => ({ limit: { mode: 'one' }, held: 'none' });
  // As sanad.mjs and notes.mjs read it: the record, this tree and base, the list files of the notes folder.
  const fits = (notes) => cache.fullRunFits(repo, cache.readFullRun(repo), { tree: cache.workTree(repo), base: 'main',
    inputs: cache.notesInputs(cache.BEFORE_PROOF_FILES.map((n) => path.join(notes, n))), notes });
  for (const { notes, file } of cases) {
    const r = await preReview({ repo, base: 'main', node: process.execPath, remote: null, notes, run, hold, noCache: true,
      places: path.join(notes, 'places.md'), siblings: path.join(notes, 'siblings.md') });
    assert.equal(r.ok, true, r.text);
    assert.equal(fits(notes), true, 'the whole run just saved counts');
    // The ticket text, outside the repository, now names ABC-123 (the commit subject must then name it).
    fs.writeFileSync(file(notes), 'ABC-123: ' + fs.readFileSync(file(notes), 'utf8'));
    assert.equal(fits(notes), false, `a changed ticket text (${path.basename(file(notes))}) matches no saved run`);
  }
});
