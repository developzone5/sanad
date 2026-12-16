// 2026-12-11 (owner, PR 1 item 2, the guards' part): while the owner has turned Sanad off ("do not use Sanad", for the
// session or the project; lib/sanad-off.cjs), policy-guard drops every ask and deny that is not part of a push or PR
// check, except the catastrophic delete and a sanad.* config write; the commit guard skips the commit scan and keeps
// every push scan. A switch that cannot be read is "on". Every case runs the real hooks on temporary repositories with
// SANAD_STATE_DIR in a temporary folder; the real ~/.claude/state is never read or written.
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Loaded only where a test needs the record's file name, so this file loads on a tree without the switch.
const sanadOff = { stateFile: (env) => require(path.join(hooks, 'lib', 'sanad-off.cjs')).stateFile(env) };
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr1-sanad-off-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const fakeTemp = path.join(root, 'faketemp');
fs.mkdirSync(fakeTemp);
const SESSION = 'pr1-sanad-off-session';

const copy = path.join(root, 'hooks');
fs.cpSync(path.join(hooks, 'lib'), path.join(copy, 'lib'), { recursive: true });
fs.writeFileSync(path.join(copy, 'precommit-guard.js'),
  fs.readFileSync(path.join(hooks, 'precommit-guard.js'), 'utf8').replace(/^const DEADLINE_MS = \d+;/m, 'const DEADLINE_MS = 300000;'));

const gitIn = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const fakeKey = 'AK' + 'IA' + 'ABCDEFGHIJKLMNOP';
const COAUTHOR = 'Co-Authored' + '-By: Cla' + 'ude <noreply@' + 'anthropic.com>';

let n = 0;
function repo() {
  const dir = path.join(root, 'repo' + (++n));
  fs.mkdirSync(path.join(dir, 'src', 'old'), { recursive: true });
  gitIn(dir, 'init', '-q');
  gitIn(dir, 'config', 'user.email', 'walk@example.com');
  gitIn(dir, 'config', 'user.name', 'walk');
  fs.writeFileSync(path.join(dir, 'src', 'app.js'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(dir, 'src', 'old', 'x.js'), 'x\n');
  gitIn(dir, 'add', '.');
  gitIn(dir, 'commit', '-q', '-m', 'init');
  return dir;
}
/** The owner types `prompt` in session `session`: the real switch hook (sanad-switch.js) gets it, as the host gives it. */
function typed(prompt, session, cwd, dir) {
  const r = spawnSync(process.execPath, [path.join(hooks, 'sanad-switch.js')], {
    input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: session, cwd, prompt }),
    encoding: 'utf8', windowsHide: true, env: { ...process.env, SANAD_STATE_DIR: dir },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Sanad is (off|on again)/, `the switch hook answered "${prompt}"`);
}
/** A state folder with the given switch: 'session' or 'project' off, 'none', 'broken' (unreadable), or 'session-on'
 *  in an off project. Each is set the way the owner sets it: by typed words. */
function stateWith(kind, cwd) {
  const dir = fs.mkdtempSync(path.join(root, 'state-'));
  if (kind === 'session' || kind === 'broken') typed('do not use Sanad', SESSION, cwd, dir);
  if (kind === 'project' || kind === 'session-on') typed('do not use Sanad in this project', 'another-session', cwd, dir);
  if (kind === 'session-on') typed('use Sanad again', SESSION, cwd, dir);
  if (kind === 'broken') fs.writeFileSync(sanadOff.stateFile({ SANAD_STATE_DIR: dir }), '{ not json');
  return dir;
}
function decide(hook, command, cwd, state, extra = {}) {
  const input = JSON.stringify({ session_id: SESSION, cwd, tool_name: 'Bash', hook_event_name: 'PreToolUse', tool_input: { command }, ...extra });
  const r = spawnSync(process.execPath, [hook], {
    input, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, SANAD_STATE_DIR: state, TEMP: fakeTemp, TMP: fakeTemp, TMPDIR: fakeTemp },
  });
  assert.equal(r.status, 0, r.stderr);
  if (!r.stdout.trim()) return { decision: 'allow', reason: '' };
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  return { decision: out.permissionDecision, reason: out.permissionDecisionReason };
}
const policy = (command, cwd, state, extra) => decide(path.join(hooks, 'policy-guard.js'), command, cwd, state, extra);
const commit = (command, cwd, state) => decide(path.join(copy, 'precommit-guard.js'), command, cwd, state);

// Asks and denies that are no push or PR check: dropped while Sanad is off.
const DROPPED = ['git reset --hard HEAD~1', 'git branch -D topic', 'rm -r src/old', 'sed -i s/1/2/ src/app.js', 'git clean -fdx'];
// Push and PR checks, the catastrophic delete and a sanad.* config write: kept, answer for answer.
// The review's cases: an alias that can hide a PR command, a GraphQL mutation and a write to a pull request by the API.
const KEPT = ['git push origin HEAD', 'git push --force origin HEAD', 'gh pr create --draft --base staging --title t --body b', 'gh pr merge 1', 'gh release create v1', 'rm -rf /', 'git config sanad.lane workflow', 'git config --global sanad.attribution allow',
  "gh alias set ship 'pr merge 1'", "gh api graphql -f query='mutation { mergePullRequest(input: {}) { clientMutationId } }'", 'gh api -X PATCH repos/o/r/pulls/1 -f state=closed'];

function offFor(scope) {
  const dir = repo();
  const on = stateWith('none', dir);
  const off = stateWith(scope, dir);
  for (const c of DROPPED) {
    assert.notEqual(policy(c, dir, on).decision, 'allow', 'with Sanad on: ' + c);
    const d = policy(c, dir, off);
    assert.equal(d.decision, 'allow', c + ' -> ' + d.reason);
  }
  for (const c of KEPT) {
    const a = policy(c, dir, on), b = policy(c, dir, off);
    assert.notEqual(a.decision, 'allow', 'with Sanad on: ' + c);
    assert.deepEqual(b, a, c);
  }
}
// One test per scope, each with its own plain title (the proof tool reads titles from the source).
test('[item 2] Sanad off for the session: asks and denies outside push and PR checks are dropped; push and PR checks, the catastrophic delete and sanad.* config answer as with Sanad on', () => offFor('session'));
test('[item 2] Sanad off for the project: asks and denies outside push and PR checks are dropped; push and PR checks, the catastrophic delete and sanad.* config answer as with Sanad on', () => offFor('project'));

test('[item 2] only this session\'s or this project\'s switch counts: an unreadable file, "use Sanad again" for this session, or another session\'s switch keep the guards', () => {
  const dir = repo();
  assert.equal(policy(DROPPED[0], dir, stateWith('session', dir)).decision, 'allow', 'this session off: dropped');
  const other = fs.mkdtempSync(path.join(root, 'state-'));
  typed('do not use Sanad', 'another-session', dir, other);
  for (const state of [stateWith('broken', dir), stateWith('session-on', dir), other]) {
    for (const c of DROPPED) assert.notEqual(policy(c, dir, state).decision, 'allow', c);
  }
});

// ---- the commit guard ------------------------------------------------------------------------------------------------

test('[item 2] commit guard: with Sanad off a commit is not scanned; with Sanad on it is', () => {
  const dir = repo();
  fs.writeFileSync(path.join(dir, 'src', 'cfg.js'), `const key = '${fakeKey}';\n`);
  gitIn(dir, 'add', 'src/cfg.js');
  const on = stateWith('none', dir), off = stateWith('session', dir);
  assert.equal(commit('git commit -q -m x', dir, on).decision, 'deny');
  assert.equal(commit('git commit -q -m x', dir, off).decision, 'allow');
  assert.equal(commit(`git commit -q -m x -m "${COAUTHOR}"`, dir, off).decision, 'allow');
  const unclear = 'git $(echo commit) -q -m x';   // a commit whose shape cannot be scanned
  assert.equal(commit(unclear, dir, on).decision, 'ask');
  assert.equal(commit(unclear, dir, off).decision, 'allow');
});

test('[item 2] commit guard: with Sanad off a commit with a key goes through, but every push is still scanned', () => {
  const dir = repo();
  fs.writeFileSync(path.join(dir, 'src', 'staged.js'), `const key = '${fakeKey}';\n`);
  gitIn(dir, 'add', 'src/staged.js');
  assert.equal(commit('git commit -q -m x', dir, stateWith('session', dir)).decision, 'allow');
  gitIn(dir, 'rm', '-q', '--cached', 'src/staged.js');
  fs.rmSync(path.join(dir, 'src', 'staged.js'));
  const bare = path.join(root, 'bare' + n + '.git');
  gitIn(root, 'init', '-q', '--bare', bare);
  gitIn(dir, 'remote', 'add', 'origin', bare);
  gitIn(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  gitIn(dir, 'branch', '-q', '--set-upstream-to=origin/main');
  fs.writeFileSync(path.join(dir, 'src', 'cfg.js'), `const key = '${fakeKey}';\n`);
  gitIn(dir, 'add', 'src/cfg.js');
  gitIn(dir, 'commit', '-q', '-m', 'a key');
  const on = stateWith('none', dir), off = stateWith('session', dir);
  const a = commit('git push origin HEAD:main', dir, on), b = commit('git push origin HEAD:main', dir, off);
  assert.equal(a.decision, 'deny', a.reason);
  assert.deepEqual(b, a);
  const unclear = 'git $(echo push)';             // a push whose shape cannot be scanned
  assert.deepEqual(commit(unclear, dir, off), commit(unclear, dir, on));
  assert.equal(commit(unclear, dir, off).decision, 'deny');
});
