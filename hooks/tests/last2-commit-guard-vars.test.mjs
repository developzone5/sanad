// 2026-12-08 (owner, last fix part 2, C8; test 11 problem 14): "Find why two git commit calls took 125 and 175 seconds
// in test 11. Remove the cause if it is Sanad's." The cause: Sanad's own commit guard asked for permission, since it could
// not read the folder of `R=<repo>; ... cd $R && git commit` (session log: "this commit cannot be scanned for secrets
// (working directory could not be resolved)"), and the call waited on the permission window. These tests run the real
// guard on a real repository; only its scan budget is raised in a copy, as guard-gaps.test.mjs does, so a busy machine
// cannot turn a verdict into "ask".
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'last2-commit-vars-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const slash = (p) => p.replace(/\\/g, '/');

const copy = path.join(root, 'hooks');
fs.cpSync(path.join(hooks, 'lib'), path.join(copy, 'lib'), { recursive: true });
fs.writeFileSync(path.join(copy, 'precommit-guard.js'),
  fs.readFileSync(path.join(hooks, 'precommit-guard.js'), 'utf8').replace(/^const DEADLINE_MS = \d+;/m, 'const DEADLINE_MS = 300000;'));

const gitIn = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
function repo(name, text) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  gitIn(dir, 'init', '-q');
  gitIn(dir, 'config', 'user.email', 'walk@example.com');
  gitIn(dir, 'config', 'user.name', 'walk');
  fs.writeFileSync(path.join(dir, 'a.txt'), text);
  gitIn(dir, 'add', 'a.txt');
  return slash(dir);
}
const elsewhere = path.join(root, 'not-a-repo');
fs.mkdirSync(elsewhere);

function decide(command) {
  const input = JSON.stringify({ cwd: elsewhere, tool_name: 'Bash', hook_event_name: 'PreToolUse', tool_input: { command } });
  const r = spawnSync(process.execPath, [path.join(copy, 'precommit-guard.js')], { input, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  if (!r.stdout.trim()) return { decision: 'allow', reason: '' };
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  return { decision: out.permissionDecision, reason: out.permissionDecisionReason };
}

const clean = repo('clean', 'hello\n');
// A fake key built from parts, so this file itself never holds the pattern the guard looks for.
const fakeKey = 'AK' + 'IA' + 'ABCDEFGHIJKLMNOP';
const dirty = repo('dirty', `key = ${fakeKey}\n`);

test('[C8] a commit in `cd $R`, with R set once to a plain path, is scanned in that folder: no permission window', () => {
  const d = decide(`R=${clean}; cd $R && git commit -q -m x`);
  assert.equal(d.decision, 'allow', d.reason);
});

test('[C8] the test 11 shape: two variables, other commands first, the message file in $N', () => {
  const notes = slash(path.join(root, 'notes'));
  const d = decide(`N=${notes}; R=${clean}; cd ${slash(root)} && node -e 1; cd $R && git status --short && git commit -q -F $N/commit-msg.txt && git log --oneline -1`);
  assert.equal(d.decision, 'allow', d.reason);
});

test('[C8] the scan really reads the folder the variable names: a secret staged there is refused', () => {
  const d = decide(`R=${dirty}; cd $R && git commit -q -m x`);
  assert.equal(d.decision, 'deny', d.reason);
  assert.match(d.reason, /AWS access key id/);
});

test('[C8] a variable that is not plain still asks: set twice, set inside ( ), used before it is set, or a value with $', () => {
  for (const command of [
    `R=${clean}; R=${dirty}; cd $R && git commit -q -m x`,
    `(R=${clean}); cd $R && git commit -q -m x`,
    `cd $R && git commit -q -m x; R=${clean}`,
    `R=$HOME/x; cd $R && git commit -q -m x`,
    // Review (Codex, 2026-12-08): bash does not expand '$R' or \$R; the guard must not read them as the folder.
    `R=${clean}; cd '$R' && git commit -q -m x`,
    `R=${clean}; cd \\$R && git commit -q -m x`,
  ]) {
    const d = decide(command);
    assert.equal(d.decision, 'ask', command);
    assert.match(d.reason, /cannot be scanned for secrets/, command);
  }
});
