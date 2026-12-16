// 2026-12-11 (owner, PR 1 item 8): a ticket ID in the commit subject is asked for only when the task started from a
// ticket: the task's ticket text holds an ID. sanad.ticketRequired false turns it off, a branch marked no-ticket turns it
// off, sanad.ticketRequired true turns it on for every task. No task record, or no ticket, asks for none, with one line.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as commits from '../scripts/check-commits.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '..', 'scripts', 'check-commits.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr1-ticket-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const state = path.join(root, 'state');
// The task pointer of each test repository lives in the test's own state folder, never in ~/.claude.
process.env.SANAD_STATE_DIR = state;
// The owner's own git config (a global sanad.ticketRequired) is not read by the command under test.
const emptyConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, '');
const env = { ...process.env, SANAD_STATE_DIR: state, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' };

function repoWith(subject) {
  const repo = fs.mkdtempSync(path.join(root, 'repo-'));
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'F'); git('config', 'user.email', 'f@example.invalid');
  fs.writeFileSync(path.join(repo, 'base.txt'), 'base'); git('add', 'base.txt'); git('commit', '-qm', 'chore: base');
  git('switch', '-q', '-c', 'fix/x');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a'); git('add', 'a.txt'); git('commit', '-qm', subject);
  return { repo, git };
}
function notesWith(files) {
  const notes = fs.mkdtempSync(path.join(root, 'notes-'));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(notes, name), text);
  return notes;
}
const run = (repo, ...extra) => spawnSync(process.execPath, [script, '--repo', repo, '--base', 'main', ...extra], { encoding: 'utf8', windowsHide: true, env });

test('pr1 item 8: the rule in order: false off, the mark off, true on, else only a ticket text with an ID', () => {
  assert.equal(typeof commits.ticketRule, 'function', 'check-commits.mjs exports ticketRule');
  const withId = notesWith({ 'ticket-text.md': 'LRK-900: the filter forgets the second click.\n' });
  const noId = notesWith({ 'ticket-text.md': 'The filter forgets the second click.\n' });
  const rule = (o) => { const r = commits.ticketRule(o); return [r.required, r.ids.join(',')]; };
  assert.deepEqual(rule({ ticketRequired: 'false', notes: withId }), [false, ''], 'false wins over a ticket ID');
  assert.deepEqual(rule({ ticketRequired: 'true', noTicket: true, notes: withId }), [false, ''], 'the mark wins over true');
  assert.deepEqual(rule({ ticketRequired: 'true', notes: '' }), [true, ''], 'true asks on every task');
  assert.deepEqual(rule({ ticketRequired: 'TRUE', notes: noId }), [true, '']);
  assert.deepEqual(rule({ notes: withId }), [true, 'LRK-900'], 'a ticket text with an ID asks for that ID');
  assert.deepEqual(rule({ notes: noId }), [false, ''], 'a ticket text with no ID asks for none');
  assert.deepEqual(rule({ notes: '' }), [false, ''], 'no task record asks for none');
  assert.deepEqual(rule({ notes: notesWith({}) }), [false, ''], 'a task with no ticket text asks for none');
  assert.match(commits.ticketRule({ notes: noId }).why, /holds no ticket ID/);
  assert.match(commits.ticketRule({}).why, /no task record/);
});

test('pr1 item 8: a standard name with a number (UTF-8, ISO-8601, RFC-9110, SHA-256) is no ticket ID', () => {
  assert.equal(typeof commits.ticketRule, 'function', 'check-commits.mjs exports ticketRule');
  const only = notesWith({ 'ticket-text.md': 'Save names as UTF-8 and dates as ISO-8601 (RFC-3339); hash with SHA-256.\n' });
  assert.deepEqual(commits.ticketRule({ notes: only }).ids, []);
  assert.equal(commits.ticketRule({ notes: only }).required, false);
  const mixed = notesWith({ 'ticket-text.md': 'LRK-77: store the title as UTF-8.\n' });
  assert.deepEqual(commits.ticketRule({ notes: mixed }).ids, ['LRK-77']);
});

test('pr1 item 8: the ticket text is read as sanad.mjs reads it: task.json ticket file, then ticket-text.md, then ticket.md', () => {
  assert.equal(typeof commits.ticketRule, 'function', 'check-commits.mjs exports ticketRule');
  const outside = path.join(root, 'ticket-from-task.txt');
  fs.writeFileSync(outside, 'ABC-12 make the export faster\n');
  const notes = notesWith({ 'task.json': JSON.stringify({ ticket: outside }), 'ticket-text.md': 'XYZ-3\n', 'ticket.md': 'QQ-1\n' });
  assert.deepEqual(commits.ticketRule({ notes }).ids, ['ABC-12']);
  assert.deepEqual(commits.ticketRule({ notes: notesWith({ 'ticket.md': 'From the ticket QQ-1 and its parent QQ-0.\n' }) }).ids, ['QQ-1', 'QQ-0']);
  assert.deepEqual(commits.ticketRule({ notes: notesWith({ 'task.json': '{ broken', 'ticket-text.md': 'LRK-5 x\n' }) }).ids, ['LRK-5'], 'a broken task.json is skipped');
});

test('pr1 item 8: the command with a ticket ID in the ticket text asks for that ID, and names a wrong one', () => {
  const notes = notesWith({ 'ticket-text.md': 'LRK-900: the filter forgets the second click.\n' });
  let { repo, git } = repoWith('fix(homework): clear filter on second click');
  let r = run(repo, '--notes', notes);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /does not end with the ticket ID in brackets, e\.g\. "fix\(homework\): clear filter on second click \(LRK-900\)"/);
  git('commit', '-q', '--amend', '-m', 'fix(homework): clear filter on second click (LRK-901)');
  r = run(repo, '--notes', notes);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /names LRK-901, but the task's ticket is LRK-900/);
  git('commit', '-q', '--amend', '-m', 'fix(homework): clear filter on second click (LRK-900)');
  r = run(repo, '--notes', notes);
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /COMMITS: one clean commit/);
  ({ repo } = repoWith('fix: no id here'));
  git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  git('config', 'sanad.ticketRequired', 'false');
  assert.equal(run(repo, '--notes', notes).status, 0, 'sanad.ticketRequired false still turns it off');
});

test('pr1 item 8: the command with no ticket ID, no ticket text or no task record asks for none, and says why in one line', () => {
  const { repo } = repoWith('fix(homework): clear filter on second click');
  let r = run(repo, '--notes', notesWith({ 'ticket-text.md': 'The filter forgets the second click.\n' }));
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /^COMMITS NOTE: no ticket ID asked for: the task's ticket text \(.*ticket-text\.md\) holds no ticket ID$/m);
  r = run(repo, '--notes', notesWith({}));
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /^COMMITS NOTE: no ticket ID asked for: the task has no ticket text in /m);
  r = run(repo);
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /^COMMITS NOTE: no ticket ID asked for: no task record for this work tree/m);
  assert.equal(r.stdout.split('\n').filter((l) => l.startsWith('COMMITS NOTE')).length, 1);
});

test('pr1 item 8: with no --notes the work tree\'s own task pointer names the notes folder', async () => {
  const { setTaskDir } = await import('../scripts/notes-dir.mjs');
  const { repo } = repoWith('fix(homework): clear filter on second click');
  const notes = notesWith({ 'ticket-text.md': 'PAY-77 the refund is counted twice.\n' });
  setTaskDir(repo, notes);
  const r = run(repo);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /\(PAY-77\)/);
  assert.doesNotMatch(r.stdout, /COMMITS NOTE/);
});

test('pr1 item 8: subjectProblems keeps its old default for callers that pass nothing, and names an ID not of the task', () => {
  assert.match(commits.subjectProblems('fix: no id')[0], /does not end with the ticket ID/);
  assert.deepEqual(commits.subjectProblems('fix: an id (AB-1)', { ticketIds: ['AB-1', 'AB-2'] }), []);
  assert.match(commits.subjectProblems('fix: an id (AB-3)', { ticketIds: ['AB-1', 'AB-2'] })[0] || '', /names AB-3, but the task's ticket is AB-1 or AB-2/);
});
