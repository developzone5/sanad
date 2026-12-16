// 2026-12-11 (owner, PR 1 item 8): a ticket ID is asked for only when the task started from a ticket (its ticket text
// holds an ID), or on every task with `git config sanad.ticketRequired true`. The printed steps read the same rule as the
// commit check (check-commits.mjs ticketRule, through sanad.mjs readFacts), so they never tell the developer to add
// --no-ticket when no ID would be asked anyway.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr1-ticket-steps-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
// The task pointer lives in the test's own state folder, never in ~/.claude; the owner's own git config is not read.
const state = path.join(root, 'state');
const emptyConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, '');
Object.assign(process.env, { SANAD_STATE_DIR: state, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' });
delete process.env.CLAUDE_CODE_SESSION_ID;
const env = { ...process.env };

const sanad = await import('../scripts/sanad.mjs');
const steps = await import('../scripts/steps.mjs');
const commits = await import('../scripts/check-commits.mjs');

// A repository on a task branch with one commit whose subject names no ticket ID, and the task's notes folder.
function task({ ticketText, setting, marked = false } = {}) {
  const repo = fs.mkdtempSync(path.join(root, 'repo-'));
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env });
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'F'); git('config', 'user.email', 'f@example.invalid'); git('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(repo, 'base.txt'), 'base'); git('add', 'base.txt'); git('commit', '-qm', 'chore: base');
  git('switch', '-q', '-c', 'fix/date');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a'); git('add', 'a.txt'); git('commit', '-qm', 'fix(list): show the date');
  if (setting !== undefined) git('config', 'sanad.ticketRequired', setting);
  if (marked) git('config', 'branch.fix/date.sanadNoTicket', 'true');
  const notes = fs.mkdtempSync(path.join(root, 'notes-'));
  if (ticketText !== undefined) fs.writeFileSync(path.join(notes, 'ticket-text.md'), ticketText);
  return { repo, notes, setting, marked };
}
const slash = (p) => p.split(path.sep).join('/');
// The printed lines of one step, with the real facts of the task.
function stepText(id, t, f) {
  const c = { gate: '/g', repo: slash(t.repo), notes: slash(t.notes), base: 'main', engine: 'claude', size: 'small', lane: 'small', sides: [] };
  return steps.STEPS.find((s) => s.id === id).lines(c, f).map((l) => l.text).join('\n');
}
const facts = (t) => sanad.readFacts({ repo: t.repo, notes: t.notes });
// The commit check itself on the same task: exit 0 means no ID was asked for.
const commitCheck = (t) => spawnSync(process.execPath, [path.join(scripts, 'check-commits.mjs'), '--repo', t.repo, '--base', 'main', '--notes', t.notes], { encoding: 'utf8', windowsHide: true, env });

test('[PR1-8] ticket text with no ID and no setting: no ID asked, and no step names --no-ticket', () => {
  const t = task({ ticketText: 'Show the date in the list\n' });
  const f = facts(t);
  assert.deepEqual(f.ticket, { hasId: false, marked: false, required: false });
  assert.doesNotMatch(stepText('start', t, { ...f, has: { ...f.has, lines: false } }), /--no-ticket/, 'the start step');
  assert.doesNotMatch(stepText('commit', t, f), /--no-ticket/, 'the commit step');
  assert.doesNotMatch(stepText('checks-before-proof', t, f), /--no-ticket/, 'the checks step');
  const r = commitCheck(t);
  assert.equal(r.status, 0, 'the commit check asks for no ID either: ' + r.stdout + r.stderr);
});

test('[PR1-8] no ticket text yet and no setting: the start step does not ask for --no-ticket', () => {
  const t = task({});
  const f = facts(t);
  assert.deepEqual(f.ticket, { hasId: null, marked: false, required: false });
  assert.doesNotMatch(stepText('start', t, { ...f, has: { ...f.has, lines: false } }), /--no-ticket/);
  assert.equal(commitCheck(t).status, 0);
});

test('[PR1-8] sanad.ticketRequired true: ticket text with no ID gets the mark, and the line names the setting', () => {
  const t = task({ ticketText: 'Show the date in the list\n', setting: 'true' });
  const f = facts(t);
  assert.deepEqual(f.ticket, { hasId: false, marked: false, required: true });
  assert.match(stepText('start', t, { ...f, has: { ...f.has, lines: false } }), /lines\.mjs --from \S+ --out \S+ --no-ticket --repo /);
  assert.match(stepText('commit', t, f), /lines\.mjs --no-ticket --repo /);
  assert.match(stepText('commit', t, f), /git config sanad\.ticketRequired is true/);
  assert.equal(commitCheck(t).status, 1, 'the commit check asks for the ID');
});

test('[PR1-8] sanad.ticketRequired true and no ticket text yet: the start step says to add --no-ticket, naming the setting', () => {
  const t = task({ setting: 'true' });
  const f = facts(t);
  assert.equal(f.ticket.required, true);
  assert.match(stepText('start', t, { ...f, has: { ...f.has, lines: false } }), /add --no-ticket --repo .*git config sanad\.ticketRequired is true/);
});

test('[PR1-8] ticket text with an ID asks for it; the mark and sanad.ticketRequired false turn it off; no step names --no-ticket', () => {
  const withId = task({ ticketText: 'LRK-843 show the date\n' });
  assert.deepEqual(facts(withId).ticket, { hasId: true, marked: false, required: true });
  assert.equal(commitCheck(withId).status, 1, 'the subject lacks LRK-843');
  for (const t of [task({ ticketText: 'LRK-843 show the date\n', setting: 'false' }), task({ ticketText: 'Show the date\n', setting: 'true', marked: true })]) {
    const f = facts(t);
    assert.equal(f.ticket.required, false, JSON.stringify({ setting: t.setting, marked: t.marked }));
    assert.doesNotMatch(stepText('commit', t, f), /--no-ticket/);
    assert.equal(commitCheck(t).status, 0);
  }
  assert.doesNotMatch(stepText('commit', withId, facts(withId)), /--no-ticket/);
});

test('[PR1-8] readFacts follows ticketRule exactly (one source of truth)', () => {
  const cases = [
    {}, { ticketText: 'x\n' }, { ticketText: 'AB-1 x\n' }, { ticketText: 'x\n', setting: 'true' }, { setting: 'true' },
    { ticketText: 'AB-1 x\n', setting: 'FALSE' }, { ticketText: 'AB-1 x\n', marked: true }, { ticketText: 'x\n', setting: 'True', marked: true },
  ];
  assert.equal(typeof commits.ticketRule, 'function', 'check-commits.mjs exports the one ticket rule');
  for (const one of cases) {
    const t = task(one);
    const want = commits.ticketRule({ ticketRequired: one.setting || '', noTicket: Boolean(one.marked), notes: t.notes }).required;
    assert.equal(facts(t).ticket.required, want, JSON.stringify(one));
  }
});
