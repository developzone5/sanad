// 2026-12-22 (review of 1.6.5): commands the two guards read wrongly: a line break after git's own options, a push whose
// output is kept or dropped, options before a kubectl verb, dropdb in a new container, a program inside node_modules, and
// a git field that starts the signing program. The real hooks get synthetic PreToolUse input on a temporary repository; no
// command under test is ever run.
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read2-commands-'));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 }); } catch { /* temp dir */ } });
const state = path.join(root, 'state'), work = path.join(root, 'work');
fs.mkdirSync(state); fs.mkdirSync(work);
// Every git command names its temporary repository in full.
const gitIn = (...args) => execFileSync('git', ['-C', work, ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
gitIn('init', '-q', '-b', 'feature');
gitIn('config', 'user.name', 'walk'); gitIn('config', 'user.email', 'walk@example.com');
fs.writeFileSync(path.join(work, 'app.js'), 'module.exports = 1;\n');
gitIn('add', 'app.js'); gitIn('commit', '-q', '-m', 'test: seed');

function decide(command, tool, hook) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(hooks, hook)], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, SANAD_STATE_DIR: state, TEMP: root, TMP: root, TMPDIR: root } });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code !== 0) return reject(new Error(command + ': ' + err));
      const h = out.trim() ? JSON.parse(out).hookSpecificOutput : {};
      resolve({ decision: h.permissionDecision || 'allow', reason: h.permissionDecisionReason || '' });
    });
    child.stdin.end(JSON.stringify({ session_id: 'r165-read2', cwd: work, tool_name: tool, hook_event_name: 'PreToolUse', tool_input: { command } }));
  });
}
async function every(commands, wanted, reason, { tool = 'Bash', hook = 'policy-guard.js' } = {}) {
  const wrong = [], list = [...commands];
  const next = async () => {
    for (let c = list.shift(); c; c = list.shift()) {
      const d = await decide(c, tool, hook);
      if (d.decision !== wanted || (reason && !reason.test(d.reason))) wrong.push(c + '\n    -> ' + d.decision + ' ' + d.reason);
    }
  };
  await Promise.all([next(), next(), next(), next()]);
  assert.deepEqual(wrong, [], 'expected ' + wanted + ' for each');
}
const PS = { tool: 'PowerShell' };
const AS_PUSH = /targets `main`|before it publishes|push cannot be checked/;

test('a line break after git\'s own options hides nothing: a read passes, a push is judged as a push', async () => {
  await every(['git -C . \\\n  log --oneline -3', 'git \\\n  log --oneline -3', 'git -C \\\n . \\\n log -1'], 'allow');
  await every(['git -C . `\n  log --oneline -3', 'git -C . `\r\n  log --oneline -3'], 'allow', null, PS);
  await every(['git -C . \\\n  push origin HEAD:main', 'git \\\n push origin HEAD:main'], 'deny', /targets `main`/);
  // A break after the word itself was refused before 1.6.5 too, as a push nobody can read; that stays.
  await every(['git \\\n push \\\n origin HEAD:main', 'git push \\\n origin HEAD:feature'], 'deny');
  await every(['git -C . `\n  push origin HEAD:main', 'git -C . `\r\n  push origin HEAD:main'], 'deny', /targets `main`/, PS);
});

test('a backslash that joins no line leaves the push on the next line in sight', () => every([
  'echo hi # a note \\\ngit push origin HEAD:main', 'echo hi \\\\\ngit push origin HEAD:main'], 'deny', AS_PUSH));

test('a push whose output is kept or dropped, or that another program starts, is refused', async () => {
  await every(['$null = git push origin HEAD:main', '$out = git push origin HEAD:main 2>&1', '[void](git push origin HEAD:main)', 'Measure-Command { git push origin HEAD:main }'], 'deny', AS_PUSH, PS);
  await every(['setsid git push origin HEAD:main', 'if git push origin HEAD:main; then echo ok; fi', '! git push origin HEAD:main'], 'deny', AS_PUSH);
});

test('control: kept output, measured commands and text are not stopped', async () => {
  await every(['$b = git branch --show-current; Write-Host $b', '$msg = "git push origin main"; Write-Host $msg', 'Measure-Command { npm test }', '[int]$n = 3; $n + 1',
    '$x = @(git diff --name-only); $x.Count', 'if (Test-Path a.txt) { git status } else { git log -1 }'], 'allow', null, PS);
  await every(['setsid npm run dev', 'if git diff --quiet; then echo clean; fi', 'if [ "$x" = git ]; then echo push; fi', 'log() { echo "$1"; }; log start; git status'], 'allow');
});

test('kubectl delete asks with any option before the verb', async () => {
  await every(['kubectl --v 6 delete pod web', 'kubectl -l app=web delete pod'], 'ask', /kubectl delete/);
  await every(['kubectl -l app=delete get pods', 'kubectl get pods -l app=web', 'kubectl -n delete get pods'], 'allow');
});

test('dropdb in a new container asks as it does in a running one', async () => {
  await every(['docker run --rm postgres:16 dropdb -h db app', 'docker compose run --rm db dropdb app'], 'ask', /dropdb/);
  await every(['docker run --rm postgres:16 psql --version', 'docker compose up -d'], 'allow');
});

test('a program inside node_modules is judged by its own name', async () => {
  await every(['pkill -f node_modules/.bin/vite'], 'allow');
  await every(['pkill -f node_modules', 'pkill -f "node node_modules/.bin/vite"', 'pkill -f node_modules/@anthropic-ai/claude-code'], 'ask', /stops programs by name/);
});

test('a git field that starts the signing program is no read-only use', async () => {
  const end = '; echo "the commit: $(git rev-parse HEAD)"', opts = { hook: 'precommit-guard.js' };
  await every(['git for-each-ref --sort=signature:grade' + end, 'git for-each-ref "--format=%(*signature:grade)"' + end], 'ask', null, opts);
  await every(['git for-each-ref --sort=refname' + end], 'allow', null, opts);
});
