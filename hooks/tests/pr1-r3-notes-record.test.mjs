// Codex re-check r2 of PR 109 (2026-12-13), finding 1: a task started with `sanad.mjs start --notes ./notes` in a work
// tree that does not ignore that folder kept its second-pc.json where the check-lock guard reads a repository fixture, so
// a tool could write the owner's ask for the second PC. start now refuses such a notes folder; every notes folder it
// accepts is one whose second-pc.json the guard refuses to write. A repository's own second-pc.json stays writable.
// Everything runs in temp folders: no real state folder, session log or git setting is read or written.
import '../../skills/gate/tests/safe-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hook = path.join(hooks, 'check-lock-guard.js');
const sanadCli = path.join(hooks, '..', 'skills', 'gate', 'scripts', 'sanad.mjs');

function sandbox(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr1-r3-notes-record-')));
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
  const dirs = { locks: path.join(root, 'locks'), state: path.join(root, 'state'), home: path.join(root, 'home'), projects: path.join(root, 'projects'), codex: path.join(root, 'codex') };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  const gitconfig = path.join(root, 'empty.gitconfig');
  fs.writeFileSync(gitconfig, '[user]\n\tname = Fixture\n\temail = fixture@example.invalid\n');
  const env = {
    ...process.env, SANAD_CHECK_LOCK_DIR: dirs.locks, SANAD_STATE_DIR: dirs.state, SANAD_PROJECTS_DIR: dirs.projects, SANAD_CODEX_DIR: dirs.codex,
    HOME: dirs.home, USERPROFILE: dirs.home, TEMP: root, TMP: root, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1', CLAUDE_CODE_SESSION_ID: '',
  };
  const repo = (name) => {
    const top = path.join(root, name);
    fs.mkdirSync(path.join(top, 'tests'), { recursive: true });
    const git = (...a) => { const r = spawnSync('git', a, { cwd: top, encoding: 'utf8', windowsHide: true, env }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
    git('init', '-q'); git('config', 'core.autocrlf', 'false');
    fs.writeFileSync(path.join(top, 'app.js'), 'export const a = 1;\n');
    git('add', 'app.js'); git('commit', '-qm', 'base');
    return top;
  };
  const start = (top, notes, cwd = root) => spawnSync(process.execPath, [sanadCli, 'start', '--repo', top, '--notes', notes], { cwd, encoding: 'utf8', windowsHide: true, env });
  const ask = (cwd, tool_name, tool_input) => {
    const run = spawnSync(process.execPath, [hook], {
      input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's-1', tool_name, tool_input, cwd }),
      encoding: 'utf8', windowsHide: true, env,
    });
    assert.equal(run.status, 0, run.stderr);
    return ((run.stdout.trim() ? JSON.parse(run.stdout) : {}).hookSpecificOutput || {}).permissionDecision || 'allow';
  };
  return { root, repo, start, ask };
}
const refused = (r, folder) => {
  const out = r.stdout + r.stderr;
  assert.notEqual(r.status, 0, out);
  assert.match(out, /start refused/, out);
  assert.match(out, /git does not ignore it/, out);
  if (folder) { assert.ok(out.includes(`"/${folder}/"`), out); assert.match(out, /info\/exclude or \.gitignore/, out); }
};

test('[r3 109 F1] start refuses a notes folder in the repository that git does not ignore; every notes folder it accepts keeps second-pc.json from tools', (t) => {
  const s = sandbox(t);
  const repo = s.repo('repo');
  // The finding's input: `--notes ./notes` typed in the repository, git ignoring nothing there.
  refused(s.start(repo, './notes', repo), 'notes');
  assert.equal(fs.existsSync(path.join(repo, 'notes')), false, 'no notes folder was made in the repository');
  // A folder that does not exist yet, two levels down.
  refused(s.start(repo, path.join(repo, 'work', 'sanad-notes')), 'work/sanad-notes');
  assert.equal(fs.existsSync(path.join(repo, 'work')), false, 'no folder was made on the way');
  // The repository top itself.
  refused(s.start(repo, repo));
  assert.equal(fs.existsSync(path.join(repo, 'task.json')), false, 'no task was written at the top');

  // A notes folder outside the repository: accepted, and its record is the owner's.
  const outside = path.join(s.root, 'notes');
  const ok = s.start(repo, outside);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.ok(fs.existsSync(path.join(outside, 'task.json')));
  assert.equal(s.ask(repo, 'Write', { file_path: path.join(outside, 'second-pc.json'), content: '{}' }), 'deny', 'outside the repository');
  // The same folder name inside the repository once git ignores it: accepted, and its record is the owner's.
  fs.writeFileSync(path.join(repo, '.git', 'info', 'exclude'), '/notes/\n');
  const ignored = s.start(repo, './notes', repo);
  assert.equal(ignored.status, 0, ignored.stdout + ignored.stderr);
  assert.ok(fs.existsSync(path.join(repo, 'notes', 'task.json')));
  assert.equal(s.ask(repo, 'Write', { file_path: path.join(repo, 'notes', 'second-pc.json'), content: '{}' }), 'deny', 'ignored by git');
  assert.equal(s.ask(repo, 'Write', { file_path: 'notes/second-pc.json', content: '{}' }), 'deny', 'ignored by git, a relative path');
  assert.equal(s.ask(repo, 'Bash', { command: 'echo {} > notes/second-pc.json' }), 'deny', 'a shell write');
  // A repository fixture of the same name: edited freely.
  assert.equal(s.ask(repo, 'Write', { file_path: path.join(repo, 'tests', 'second-pc.json'), content: '{}' }), 'allow', 'a fixture');
});

test('[r3 109 F1] a notes folder inside another repository\'s work tree that does not ignore it is refused too', (t) => {
  const s = sandbox(t);
  const repo = s.repo('repo'), other = s.repo('other');
  const notes = path.join(other, 'notes');
  refused(s.start(repo, notes), 'notes');
  assert.equal(fs.existsSync(notes), false, 'no notes folder was made in the other repository');
  // Ignored there, it is accepted, and the guard refuses a tool's write of its record.
  fs.writeFileSync(path.join(other, '.gitignore'), 'notes/\n');
  const ok = s.start(repo, notes);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.equal(s.ask(repo, 'Write', { file_path: path.join(notes, 'second-pc.json'), content: '{}' }), 'deny');
});
