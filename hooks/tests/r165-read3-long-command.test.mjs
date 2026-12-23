// 2026-12-22 (third review of 1.6.5): the host stops a slow hook and then runs the command, and 100,000 characters of small
// functions took the guards 37 seconds. The reading has a clock now: past it the guards answer by the words the command holds.
// The first test turns the clock down, so it needs no long command; the second measures real long ones (GitHub only).
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { parseCommand } = createRequire(import.meta.url)(path.join(hooks, 'lib', 'shell-command.cjs'));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read3-long-'));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 }); } catch { /* temp dir */ } });
const state = path.join(root, 'state'), work = path.join(root, 'work');
fs.mkdirSync(state); fs.mkdirSync(work);
execFileSync('git', ['-C', work, 'init', '-q', '-b', 'feature'], { windowsHide: true });

function decide(command, hook, tool = 'Bash') {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(hooks, hook)], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, SANAD_STATE_DIR: state, TEMP: root, TMP: root, TMPDIR: root } });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code !== 0) return reject(new Error(hook + ': ' + err.slice(0, 500)));
      const h = out.trim() ? JSON.parse(out).hookSpecificOutput : {};
      resolve({ decision: h.permissionDecision || 'allow', reason: h.permissionDecisionReason || '' });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ session_id: 'r165-read3', cwd: work, tool_name: tool, hook_event_name: 'PreToolUse', tool_input: { command } }));
  });
}
const PUSH = 'git push origin HEAD:main', COMMIT = 'git commit -m x', POLICY = 'policy-guard.js', SCAN = 'precommit-guard.js';

test('a reading that is not done in time ends in an error; without a limit it goes on', () => {
  const some = 'a; b; c';
  assert.throws(() => parseCommand(some, { tool: 'Bash', guard: true, until: 1 }), /too long/);
  assert.equal(parseCommand(some, { tool: 'Bash', guard: true, until: Date.now() + 600000 }).length, 3);
  assert.equal(parseCommand(some, { tool: 'Bash' }).length, 3);
});

// 2026-12-23 (last read of 1.6.5): other work passed here. The rule is now: a command that was not read to its end always
// asks (the push guard), whatever its words are; a `DROP TABLE` behind such a pipe had passed. The commit guard is unchanged.
test('a pipe too long to read: a push in the command is refused, a commit asks, and other work asks too', async () => {
  const pipe = 'a|'.repeat(1000) + 'cat\n';
  assert.equal((await decide(pipe + PUSH, POLICY)).decision, 'deny');
  assert.match((await decide(pipe + PUSH, SCAN)).reason, /could not be read/);
  const saved = await decide(pipe + COMMIT, SCAN);
  assert.equal(saved.decision, 'ask');
  assert.match(saved.reason, /could not be read/);
  for (const [hook, wanted] of [[POLICY, 'ask'], [SCAN, 'allow']]) assert.equal((await decide(pipe + 'ls', hook)).decision, wanted);
});

test('a command too long to read that opens a pull request or marks one ready is refused, however gh or git is written', async () => {
  const pipe = 'a|'.repeat(1000) + 'cat\n';
  for (const last of ['gh pr create --draft --base develop --title x --body y', 'gh pr ready 5', 'gh.exe pr ready', '"gh" pr ready', 'g\\h pr ready', 'gh api repos/o/r/pulls -f title=x', 'git status']) {
    const d = await decide(pipe + last, POLICY);
    assert.equal(d.decision, 'deny', last);
    assert.match(d.reason, /too long to read/, last);
  }
  assert.equal((await decide('a|'.repeat(1000) + 'cat\n& "C:\\Program Files\\GitHub CLI\\gh.exe" pr ready 5', POLICY, 'PowerShell')).decision, 'deny');
  assert.equal((await decide(pipe + 'git ci -m x', SCAN)).decision, 'ask');       // `ci` may be an alias of a commit
  // No git word: not refused. (2026-12-23: the push guard asks now, by the rule above.)
  for (const [hook, wanted] of [[POLICY, 'ask'], [SCAN, 'allow']]) assert.equal((await decide(pipe + 'npm test # the digit, and the high one', hook)).decision, wanted);
});

test('100,000 characters of functions, blocks or variables are judged long before the hooks\' own limit', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  const fill = (f) => { let s = ''; for (let k = 0; s.length < 100000; k++) s += f(k); return s + '\n' + PUSH; };
  for (const [name, command, tool] of [['functions', fill((k) => `f${k}() { :; }; f${k};`), 'Bash'], ['moving functions', fill((k) => `f${k}() { cd x; }; f${k};`), 'Bash'], ['blocks', fill((k) => `1 | % { a${k} };`), 'PowerShell'],
    ['variables', fill((k) => `x=v${k}; $x;`), 'Bash'], ['spaces', fill(() => ' '.repeat(1000)), 'Bash']]) {
    for (const hook of [POLICY, SCAN]) {
      const start = Date.now(), d = await decide(command, hook, tool), took = Date.now() - start;
      assert.equal(d.decision, 'deny', name + ' ' + hook);
      assert.ok(took < 20000, `${name}: took ${took} ms`);
    }
  }
});
