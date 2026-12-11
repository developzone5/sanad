// hooks/lib/sanad-off.cjs: the owner's "do not use Sanad" for the session, "... in this project" for the project.
// 2026-12-11 (owner, PR 1 item 2). Only typed words reach this file; this test checks the words and the record.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { matchOff, isOff, record, stateFile } = createRequire(import.meta.url)(path.join(hooks, 'lib', 'sanad-off.cjs'));
const tmp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-off-')));
const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'ignore' });

test('the words that switch, as a whole message or a line alone', () => {
  const cases = {
    'do not use Sanad': 'session',
    "Don't use sanad.": 'session',
    'please do not use sanad for this repo': 'project',
    'do not use Sanad in this project!': 'project',
    'ok\ndo not use sanad\nthanks': 'session',
    'use Sanad again': 'on-session',
    'use sanad again in this project': 'on-project',
    'لا تستخدم سند': 'session',
    'لا تستخدم سند في هذا المشروع': 'project',
    'استخدم سند مرة ثانية': 'on-session',
    'استخدم سند في هذا المشروع': 'on-project',
  };
  for (const [text, want] of Object.entries(cases)) assert.equal(matchOff(text), want, JSON.stringify(text));
});

test('words inside a longer sentence or a question switch nothing', () => {
  for (const text of [
    'why did you say do not use Sanad?',
    'do not use sanad?',
    'the README says: do not use Sanad on CI',
    'I will not use Sanad tomorrow',
    'هل قلت لا تستخدم سند؟',
    '', '   ', null, undefined, 42,
  ]) assert.equal(matchOff(text), null, JSON.stringify(text));
});

test('session off: only that session; another session and other projects stay on', () => {
  const state = tmp();
  try {
    const env = { SANAD_STATE_DIR: state };
    assert.deepEqual(isOff({ session_id: 's1', cwd: state, env }), { off: false, scope: null }, 'no record: on');
    assert.equal(record({ session_id: 's1', cwd: state, kind: 'session', env }), true);
    assert.deepEqual(isOff({ session_id: 's1', cwd: state, env }), { off: true, scope: 'session' });
    assert.deepEqual(isOff({ session_id: 's2', cwd: state, env }), { off: false, scope: null });
    record({ session_id: 's1', kind: 'on-session', env });
    assert.deepEqual(isOff({ session_id: 's1', cwd: state, env }), { off: false, scope: null });
  } finally { fs.rmSync(state, { recursive: true, force: true }); }
});

test('project off: every session and every work tree of that repository; another repository stays on', () => {
  const root = tmp();
  try {
    const env = { SANAD_STATE_DIR: path.join(root, 'state') };
    const repo = path.join(root, 'repo'), other = path.join(root, 'other'), tree = path.join(root, 'tree');
    for (const r of [repo, other]) {
      fs.mkdirSync(r);
      git(r, 'init', '-q');
      git(r, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
    }
    git(repo, 'worktree', 'add', '-q', tree);
    fs.mkdirSync(path.join(repo, 'sub'));
    record({ session_id: 's1', cwd: path.join(repo, 'sub'), kind: 'project', env });
    assert.deepEqual(isOff({ session_id: 's9', cwd: repo, env }), { off: true, scope: 'project' });
    assert.deepEqual(isOff({ session_id: 's9', cwd: tree, env }), { off: true, scope: 'project' }, 'a work tree shares the switch');
    assert.deepEqual(isOff({ session_id: 's9', cwd: other, env }), { off: false, scope: null });
    // "use Sanad again" in one session of a switched-off project: that session only.
    record({ session_id: 's9', kind: 'on-session', env });
    assert.equal(isOff({ session_id: 's9', cwd: repo, env }).off, false);
    assert.equal(isOff({ session_id: 's8', cwd: repo, env }).off, true);
    record({ session_id: 's8', cwd: tree, kind: 'on-project', env });
    assert.equal(isOff({ session_id: 's7', cwd: repo, env }).off, false, 'the project is on again');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a record that cannot be read means on; a bad kind writes nothing', () => {
  const state = tmp();
  try {
    const env = { SANAD_STATE_DIR: state };
    fs.writeFileSync(stateFile(env), '{ not json');
    assert.deepEqual(isOff({ session_id: 's1', cwd: state, env }), { off: false, scope: null });
    assert.equal(record({ session_id: 's1', kind: 'everything', env }), false);
    assert.equal(record({ kind: 'session', env }), false, 'no session id');
    assert.equal(fs.readFileSync(stateFile(env), 'utf8'), '{ not json');
  } finally { fs.rmSync(state, { recursive: true, force: true }); }
});

test('old session records are dropped on the next write', () => {
  const state = tmp();
  try {
    const env = { SANAD_STATE_DIR: state };
    record({ session_id: 'old', kind: 'session', env, now: Date.now() - 40 * 86400000 });
    record({ session_id: 'new', kind: 'session', env });
    const rec = JSON.parse(fs.readFileSync(stateFile(env), 'utf8'));
    assert.deepEqual(Object.keys(rec.sessions), ['new']);
  } finally { fs.rmSync(state, { recursive: true, force: true }); }
});
