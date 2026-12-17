// 2026-12-11 (owner, PR 1 item 9): a repository with no staging, develop or dev on origin: Sanad asks the developer once
// which branch receives PRs and saves the answer for that repository (git config --local sanad.integration). The save is
// written only when origin has the branch, and the owner's newest typed message names it, and names no other branch of
// origin. Every repository, origin and session log here is the test's own (temp folders; never ~/.claude).
import './safe-env.mjs';
import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// The script is new: on a tree without it each test fails by its own assertion, not by the file's load.
const integration = await import('../scripts/integration.mjs').catch((e) => {
  if (e && e.code === 'ERR_MODULE_NOT_FOUND' && /integration\.mjs/.test(e.message)) return {};
  throw e;
});
const test = (name, fn) => nodeTest(name, (t) => {
  assert.equal(typeof integration.main, 'function', 'integration.mjs is there');
  return fn(t);
});

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '..', 'scripts', 'integration.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr1-integ-')));
nodeTest.after(() => fs.rmSync(root, { recursive: true, force: true }));
// The owner's own git config (a global sanad.integration) is never read here.
const emptyConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, '');
const projects = path.join(root, 'projects');
const codexHome = path.join(root, 'codex');
fs.mkdirSync(projects, { recursive: true });
Object.assign(process.env, { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_PROJECTS_DIR: projects, SANAD_CODEX_DIR: codexHome, SANAD_STATE_DIR: path.join(root, 'state') });
delete process.env.CLAUDE_CODE_SESSION_ID;

let count = 0;
// A clone whose origin (a bare repository) has the given branches, fetched.
function repoWith(branches) {
  const dir = path.join(root, `case${++count}`);
  const bare = path.join(dir, 'origin.git'), repo = path.join(dir, 'work');
  fs.mkdirSync(repo, { recursive: true });
  const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(dir, 'init', '-q', '--bare', bare);
  git(repo, 'init', '-q', '-b', 'main'); git(repo, 'config', 'user.name', 'F'); git(repo, 'config', 'user.email', 'f@example.invalid');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a'); git(repo, 'add', 'a.txt'); git(repo, 'commit', '-qm', 'chore: base');
  git(repo, 'remote', 'add', 'origin', bare);
  for (const b of branches) { if (b !== 'main') git(repo, 'branch', b); git(repo, 'push', '-q', 'origin', b); }
  return { repo, git: (...a) => git(repo, ...a) };
}
const typed = (text) => ({ type: 'user', message: { role: 'user', content: text }, origin: { kind: 'human' } });
const claudeSaid = (text) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
const toolResult = (text) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: text }] } });
// A session log under the test's projects folder, in the folder of `repo` (the slug note-check.mjs uses).
function logOf(repo, rows, name = 'session') {
  const top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();
  const folder = path.join(projects, path.resolve(top).replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `${name}.jsonl`);
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return file;
}
const saved = (git) => { try { return git('config', '--local', '--get', 'sanad.integration'); } catch { return ''; } };
const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', windowsHide: true, env: process.env });

test('pr1 item 9: show names the saved branch, else staging, develop or dev of origin, else NONE with the save command', () => {
  let { repo, git } = repoWith(['main', 'develop']);
  assert.deepEqual(integration.show({ repo }), ['INTEGRATION: develop (found on origin)']);
  ({ repo, git } = repoWith(['main', 'trunk']));
  let line = integration.show({ repo })[0];
  assert.match(line, /^INTEGRATION: NONE — origin has no staging, develop or dev and none is saved: ask the developer once which branch receives PRs, then save their answer: node .*integration\.mjs save --repo .* --branch <their answer>$/);
  git('config', 'sanad.integration', 'trunk');
  assert.deepEqual(integration.show({ repo }), ['INTEGRATION: trunk (git config sanad.integration)']);
  git('config', 'sanad.integration', 'gone');
  line = integration.show({ repo })[0];
  assert.match(line, /^INTEGRATION: NONE — the saved branch gone is not on origin/);
  const r = run('show', '--repo', repo);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^INTEGRATION: NONE/);
});

test('pr1 item 9: save writes git config --local only when origin has the branch and the owner\'s newest message names it alone', () => {
  const { repo, git } = repoWith(['main', 'trunk', 'qa']);
  const log = logOf(repo, [typed('please fix the export'), claudeSaid('Which branch receives PRs: trunk or qa?'), typed('Use trunk for the PRs.')]);
  const r = run('save', '--repo', repo, '--branch', 'trunk', '--transcript', log);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^INTEGRATION: saved trunk for .* \(git config --local sanad\.integration trunk\); the owner named it in /);
  assert.doesNotMatch(r.stdout, /INTEGRATION NOTE/);
  assert.equal(saved(git), 'trunk');
  assert.deepEqual(integration.show({ repo }), ['INTEGRATION: trunk (git config sanad.integration)']);
});

test('pr1 item 9: save refuses, in one line, and writes nothing, when a condition is missing', () => {
  const { repo, git } = repoWith(['main', 'trunk', 'qa']);
  const refused = (rows, branch, why) => {
    const log = logOf(repo, rows, `s${++count}`);
    const r = run('save', '--repo', repo, '--branch', branch, '--transcript', log);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(r.stdout.trim().split('\n').length, 1, r.stdout);
    assert.match(r.stdout, new RegExp('^INTEGRATION: not saved — ' + why));
    assert.equal(saved(git), '', 'nothing is written');
  };
  refused([typed('use nightly')], 'nightly', 'origin has no branch nightly');
  refused([typed('use the qa one')], 'trunk', "the owner's newest message does not name trunk as a whole word");
  refused([typed('trunk-old is not it, use the other')], 'trunk', "the owner's newest message does not name trunk");
  refused([typed('use trunk'), typed('wait, not yet')], 'trunk', "the owner's newest message does not name trunk", 'an older message does not count');
  refused([typed('trunk or qa, both fine')], 'trunk', "the owner's newest message also names qa, which origin has too");
  refused([claudeSaid('I will use trunk.')], 'trunk', 'the session log holds no message the owner typed');
  refused([typed('which one?'), toolResult('trunk')], 'trunk', "the owner's newest message does not name trunk", 'a tool result is not the owner');
  refused([typed('use trunk')], '--x', '"--x" is not a branch name');
  // A log outside the host's projects folder is not the owner's session log.
  const outside = path.join(root, 'fake.jsonl');
  fs.writeFileSync(outside, JSON.stringify(typed('use trunk')) + '\n');
  const r = run('save', '--repo', repo, '--branch', 'trunk', '--transcript', outside);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /^INTEGRATION: not saved — .*fake\.jsonl is not a session log of this host/);
  assert.equal(saved(git), '');
});

test('pr1 item 9: a main or release branch is saved only because the owner typed it, and the output says so', () => {
  const { repo, git } = repoWith(['main', 'feature/x']);
  const log = logOf(repo, [typed('There is no staging here. Open the PRs against main.')]);
  const r = run('save', '--repo', repo, '--branch', 'main', '--transcript', log);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^INTEGRATION NOTE: main is a main or release branch name; it is saved only because the owner typed it as the branch that receives PRs$/m);
  assert.equal(saved(git), 'main');
});

test('pr1 item 9: with no --transcript, this session\'s own log (CLAUDE_CODE_SESSION_ID) is read; none found is said', () => {
  const { repo, git } = repoWith(['main', 'trunk']);
  let r = run('save', '--repo', repo, '--branch', 'trunk');
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /^INTEGRATION: not saved — no session log of .* was found under .*: give --transcript/);
  logOf(repo, [typed('PRs go to trunk')], 'own-session');
  logOf(repo, [typed('nothing about branches')], 'newer-other-session');
  r = spawnSync(process.execPath, [script, 'save', '--repo', repo, '--branch', 'trunk'], { encoding: 'utf8', windowsHide: true, env: { ...process.env, CLAUDE_CODE_SESSION_ID: 'own-session' } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(saved(git), 'trunk');
});

test('pr1 item 9: on a Codex host with no Claude log, the newest Codex session of the repository is read', () => {
  const { repo, git } = repoWith(['main', 'trunk']);
  const top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();
  const dir = path.join(codexHome, 'sessions', '2026', '12', '11');
  fs.mkdirSync(dir, { recursive: true });
  const meta = { type: 'session_meta', payload: { cwd: path.resolve(top), source: 'cli' } };
  const said = (text) => ({ type: 'event_msg', payload: { type: 'user_message', message: text } });
  fs.writeFileSync(path.join(dir, 'rollout-2026-12-11T10-00-00-a.jsonl'), [meta, said('the PR base is trunk')].map((x) => JSON.stringify(x)).join('\n') + '\n');
  const r = run('save', '--repo', repo, '--branch', 'trunk');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(saved(git), 'trunk');
});

test('pr1 item 9: usage errors exit 2', () => {
  const { repo } = repoWith(['main']);
  assert.equal(run().status, 2);
  assert.equal(run('save', '--repo', repo).status, 2, 'save needs --branch');
  assert.equal(run('show', '--repo', repo, '--wrong', 'x').status, 2);
  assert.equal(run('show', '--repo', path.join(root, 'not-a-repo')).status, 2);
});

test('pr1 item 9: branchWords and judge read whole words only', () => {
  const words = integration.branchWords('Use origin/release/2.0. Not trunk-old, not «dev».');
  assert.ok(words.has('release/2.0') && words.has('trunk-old') && words.has('dev'));
  assert.ok(!words.has('trunk'));
  assert.deepEqual(integration.judge({ branch: 'dev', origin: ['dev', 'main'], message: 'استخدم dev' }), { ok: true, why: '' });
  assert.equal(integration.judge({ branch: 'dev', origin: ['dev'], message: null }).ok, false);
});

test('pr1 item 9: main is saved when the owner named it as the PR base, never from a sentence that only mentions it', () => {
  for (const message of ['main', 'Open the PRs against main.', 'the PR base is origin/main', 'use main']) {
    assert.equal(integration.judge({ branch: 'main', origin: ['main'], message }).ok, true, message);
  }
  for (const message of ['fix the main page title and the footer', 'the main problem is the login, staging is fine']) {
    const j = integration.judge({ branch: 'main', origin: ['main'], message });
    assert.equal(j.ok, false, message);
    assert.match(j.why, /names main but not as the branch that receives PRs/);
  }
});
