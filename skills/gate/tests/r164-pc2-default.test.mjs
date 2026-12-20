// 2026-12-20 (owner, 1.6.4 item 6): "pc2 by default. The owner decided: when pc2 is set up and reachable, heavy work goes
// there automatically, with no typed sentence. If it is unreachable, run here and say so in one line. The owner can still
// say "not on pc2" for a task. Change the second-PC guard only for this; every other rule that counts only the owner's typed
// words stays. Also, a yes inside a sentence ("Yes to all, with one change: ...") counts as yes."
// These tests pin: a task with a saved host uses the second PC with no record; the owner's own typed "not on pc2" saves an
// off record that turns it off for this task only; words he did not type change nothing; a reply that opens with a clear
// yes and goes on with a change is his yes to a plan question, with the change kept, and never to a push question.
// Everything runs in temp folders: no real session log, state folder or host is read or written, and no ssh runs.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { askSecondPc } from './second-pc-fixture.mjs';
import * as pc from '../../../scripts/remote/second-pc.mjs';
import * as notesModule from '../scripts/notes.mjs';
// A name a module does not export fails the test that uses it, on its assertion (not on a TypeError), so the old code fails.
const guard = (mod, name) => new Proxy(mod, { get: (t, k) => { assert.ok(typeof k !== 'string' || k in t, `${name} exports ${String(k)}`); return t[k]; } });
const notes = guard(notesModule, 'notes.mjs');

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r164-pc2-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
const state = path.join(root, 'state'), projects = path.join(root, 'projects'), codex = path.join(root, 'codex');
for (const d of [state, projects, codex]) fs.mkdirSync(d, { recursive: true });
const emptyConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, '[user]\n\tname = Fixture\n\temail = fixture@example.invalid\n');
process.env.SANAD_STATE_DIR = state;
process.env.SANAD_PROJECTS_DIR = projects;
process.env.SANAD_CODEX_DIR = codex;
process.env.GIT_CONFIG_GLOBAL = emptyConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.CLAUDE_CODE_SESSION_ID = '';
const env = () => ({ ...process.env });

let n = 0;
function work() {
  const dir = path.join(root, 'case-' + (++n));
  const repo = path.join(dir, 'repo'), notesDir = path.join(dir, 'notes');
  fs.mkdirSync(repo, { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q'); git('commit', '-q', '--allow-empty', '-m', 'base');
  git('config', 'sanad.remoteHost', 'pc2'); git('config', 'sanad.remoteRepo', 'C:/r/App');
  askSecondPc(repo, { state, notes: notesDir, asked: false });
  const task = JSON.parse(fs.readFileSync(path.join(notesDir, 'task.json'), 'utf8'));
  return { repo, notes: notesDir, startedAt: task.startedAt };
}
const slug = (p) => path.resolve(p).replace(/[^A-Za-z0-9]/g, '-');
function sessionLog(repo, rows) {
  const dir = path.join(projects, slug(repo));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'session-' + (++n) + '.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
}
const typed = (text, at) => ({ type: 'user', message: { role: 'user', content: text }, timestamp: new Date(at).toISOString(), origin: { kind: 'human' } });
const said = (text, at) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, timestamp: new Date(at).toISOString() });
const sanad = (...args) => spawnSync(process.execPath, [path.join(scripts, 'sanad.mjs'), ...args], { encoding: 'utf8', windowsHide: true, env: env(), timeout: 120000 });

test('[1.6.4 item 6] a task with a saved host uses the second PC with no typed sentence', () => {
  const w = work();
  const got = pc.secondPc(w.repo);
  assert.equal(got.on, true, 'no record, a task: on by default');
  assert.equal(got.by, 'default');
  assert.ok(pc.taskThere(w.repo), 'the task folder there is named, so evidence and the proof bind to it');
});

test('[1.6.4 item 6] the owner\'s own typed "not on pc2" turns it off for this task only; the model\'s words change nothing', () => {
  const w = work();
  sessionLog(w.repo, [typed('Fix the export. Not on pc2 for this task.', Date.parse(w.startedAt) - 30000)]);
  const r = sanad('remote', '--repo', w.repo, '--words', 'Not on pc2 for this task.');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout, 'MODE: one PC — the owner said not on pc2 for this task; everything runs here\n');
  assert.deepEqual(pc.secondPc(w.repo), { on: false, host: 'pc2', why: 'owner-off' });
  assert.equal(pc.noRemoteLine(pc.secondPc(w.repo)), 'NO-REMOTE: the owner said not to use the second PC in this task; run on this PC.');
  // The next task in the same folder starts with the default again: the off record is for its own task.
  const rec = JSON.parse(fs.readFileSync(path.join(w.notes, 'second-pc.json'), 'utf8'));
  fs.writeFileSync(path.join(w.notes, 'second-pc.json'), JSON.stringify({ ...rec, startedAt: new Date(Date.parse(w.startedAt) - 3600000).toISOString() }));
  assert.equal(pc.secondPc(w.repo).on, true, 'an earlier task\'s "not on pc2" does not count');
  // The same words in the model's own text are not the owner's: nothing is saved, the default stays.
  const m = work();
  sessionLog(m.repo, [typed('Fix the export.', Date.parse(m.startedAt) - 30000), said('Not on pc2 for this task.', Date.parse(m.startedAt) + 1000)]);
  const rm = sanad('remote', '--repo', m.repo, '--words', 'Not on pc2 for this task.');
  assert.equal(rm.status, 2, rm.stdout + rm.stderr);
  assert.equal(fs.existsSync(path.join(m.notes, 'second-pc.json')), false);
  assert.equal(pc.secondPc(m.repo).on, true);
});

test('[1.6.4 item 6] a reply that opens with a clear yes and goes on with a change is a yes; a turn-down or a loose word is not', () => {
  for (const [words, change] of [
    ['Yes to all, with one change: keep the old name.', 'with one change: keep the old name'],
    ['yes: use the second table', 'use the second table'],
    ['Go ahead - name it Orders', 'name it Orders'],
    ['نعم للكل، مع تغيير واحد: أبقِ الاسم القديم', 'مع تغيير واحد: أبقِ الاسم القديم'],
  ]) assert.deepEqual(notes.leadingYes(words), { change }, words);
  for (const words of ['Yes, but wait for the review.', 'Go ahead - but not T2', 'yes, no', 'ok, one objection', 'okay, change T2', 'yes please', 'Yes', 'نعم، لكن انتظر', 'تم، غير الاسم']) {
    assert.equal(notes.leadingYes(words), null, words);
  }
});

// The saved question and the owner's reply, as the yes/no test of 1.5.0 item 29 builds them.
let base = Date.now() + 2000;
const at = (k) => new Date(base + k * 1000).toISOString();
const say = (text, k) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, timestamp: at(k) });
const userSays = (text, k) => ({ type: 'user', message: { role: 'user', content: text }, timestamp: at(k), origin: { kind: 'human' }, userType: 'external', promptId: 'p' + k });
let made = 0;
const session = (entries) => { const f = path.join(root, `yn-session-${++made}.jsonl`); fs.writeFileSync(f, entries.map((e) => JSON.stringify(e) + '\n').join('')); return f; };
const noteScript = path.join(scripts, 'notes.mjs');
const runNotes = (args) => spawnSync(process.execPath, [noteScript, ...args], { encoding: 'utf8', windowsHide: true, env: env() });
function saved(question, forWhat) {
  const d = fs.mkdtempSync(path.join(root, 'yn-'));
  const r = runNotes(['ask-yn', '--question', question, '--for', forWhat, '--notes', d]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  base = Date.now() + 2000;
  return d;
}

test('[1.6.4 item 6] "Yes to all, with one change: ..." answers the plan question as yes, with the change kept and said', () => {
  const words = 'Yes to all, with one change: keep the old column name.';
  const d = saved('Go with this plan?', 'plan');
  const log = session([say('The plan.\nReply yes to all, or name the section to change\nGo with this plan?', 1), userSays(words, 2)]);
  const r = runNotes(['yes-no', '--words', words, '--notes', d, '--transcript', log]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^YES\/NO: yes — the owner's answer to "Go with this plan\?"/m);
  assert.match(r.stdout, /^CHANGE: the owner said yes with this change; apply it before going on: with one change: keep the old column name$/m);
  const rec = notes.readYesNo(d).answers.pop();
  assert.deepEqual([rec.answer, rec.change], ['yes', 'with one change: keep the old column name']);
  assert.equal(notes.ownerApproval(words, { notes: d, transcript: log }, 'plan').ok, true, 'the plan\'s approval reads it as yes');
});

test('[1.6.4 item 6] a yes with more words never answers a push question: the push keeps its exact plain yes', () => {
  const words = 'Yes, with one change: push to develop.';
  const d = saved('Pushing feature/one → PR base staging. Approve?', 'push-now');
  const log = session([say('Brief.\nPushing feature/one → PR base staging. Approve?', 1), userSays(words, 2)]);
  const r = runNotes(['yes-no', '--words', words, '--notes', d, '--transcript', log]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /no plain yes to a push, publish, merge or release question/);
  assert.equal(notes.ownerApproval(words, { notes: d, transcript: log }, 'push-now').ok, false);
  // A question about a push saved with no --for is read by its own words: still refused.
  const plain = fs.mkdtempSync(path.join(root, 'yn-plain-'));
  assert.equal(runNotes(['ask-yn', '--question', 'Push it now?', '--notes', plain]).status, 0);
  base = Date.now() + 2000;
  const log2 = session([say('Brief.\nPush it now?', 1), userSays('Yes: push it now.', 2)]);
  assert.equal(runNotes(['yes-no', '--words', 'Yes: push it now.', '--notes', plain, '--transcript', log2]).status, 1);
});
