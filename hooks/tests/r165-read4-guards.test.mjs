// 2026-12-23 (last read of 1.6.5): three ways past the guards. A variable's value at the top hid the one a body gives it, a
// command cut off by a reading limit passed without a question, and a read with an option that writes a file could write
// Sanad's list of checked commits. The real hooks get synthetic PreToolUse input; no command under test is ever run.
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read4-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 }); } catch { /* temp dir */ } });
const home = path.join(root, 'home'), state = path.join(home, '.claude', 'state'), work = path.join(root, 'work');
for (const d of [path.join(root, 'locks'), path.join(state, 'second-pc-setup'), work]) fs.mkdirSync(d, { recursive: true });
execFileSync('git', ['-C', work, 'init', '-q', '-b', 'feature'], { windowsHide: true });
const env = { ...process.env, SANAD_CHECK_LOCK_DIR: path.join(root, 'locks'), SANAD_STATE_DIR: state, HOME: home, USERPROFILE: home };

function decide(command, tool, hook) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(hooks, hook)], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code !== 0) return reject(new Error(hook + ': ' + err.slice(0, 500)));
      const h = out.trim() ? JSON.parse(out).hookSpecificOutput : {};
      resolve({ decision: h.permissionDecision || 'allow', reason: h.permissionDecisionReason || '' });
    });
    child.stdin.end(JSON.stringify({ session_id: 'r165-read4', cwd: work, tool_name: tool, hook_event_name: 'PreToolUse', tool_input: { command } }));
  });
}
async function every(commands, wanted, { tool = 'Bash', hook = 'policy-guard.js', reason } = {}) {
  const wrong = [], list = [...commands];
  const next = async () => {
    for (let c = list.shift(); c; c = list.shift()) {
      const d = await decide(c, tool, hook);
      if (d.decision !== wanted || (reason && !reason.test(d.reason))) wrong.push(c.slice(0, 60) + ' … ' + c.slice(-90) + '\n    -> ' + d.decision + ' ' + d.reason);
    }
  };
  await Promise.all([next(), next(), next()]);
  assert.deepEqual(wrong, [], 'expected ' + wanted + ' for each');
}
const PS = { tool: 'PowerShell' }, LOCK = { hook: 'check-lock-guard.js' };

test('a value a body gives a variable counts beside the one it has at the top, in the body and after it', async () => {
  await every(['S=status; run() { S=push; git $S origin main; }; run', 'cmd="git status"; run() { cmd="git push origin main"; $cmd; }; run', 'R=status; f() { local R=$1; git $R origin main; }; f push',
    'S=status; run() { S=push; }; run; git $S origin main', "S=status; eval 'S=push'; git $S origin main"], 'deny');
  await every(['$v = "status"; try { git fetch } catch { $v = "push"; git $v origin main }'], 'deny', PS);
  await every(['$n = "vite"; 1 | ForEach-Object { $n = "node"; Stop-Process -Name $n }'], 'ask', PS);
  await every(['S=status; run() { S=log; git $S; }; run', 'n=1; run() { n=2; echo "$n"; }; run; git status'], 'allow');
  await every(['$n = "vite"; 1 | ForEach-Object { $n = "esbuild"; Stop-Process -Name $n }'], 'allow', PS);
});

test('a command cut off by a reading limit always asks, and a catastrophic delete in it stays refused', async () => {
  for (const times of [402, 405]) {
    const long = 'cat a.txt' + ' | tr a b'.repeat(times) + '\n';
    await every(['psql -c "DROP TABLE users"', 'psql -c "DELETE FROM users"', 'find . -name x -delete', 'npm test'].map((c) => long + c), 'ask');
    await every(['rm -rf /', 'rm -r -f "$HOME"', 'r\\m -rf ~/', 'sudo rm --recursive ..', 'rm -rf \\\n  /'].map((c) => long + c), 'deny', { reason: /catastrophic target/ });
    await every(['Remove-Item -Recurse -Force ~', 'cmd /c "rd /s /q C:\\"'].map((c) => long + c), 'deny', { ...PS, reason: /catastrophic target/ });
  }
  await every(['cat a.txt' + ' | tr a b'.repeat(40) + '\nnpm test'], 'allow');
});

test('a read with an option that writes a file is refused on the list of checked commits; the read itself is free', async () => {
  const file = '~/.claude/state/second-pc-setup/0123456789abcdef-sent.json', dir = '~/.claude/state/second-pc-setup';
  await every([`sed -n 1p -e "w ${file}" mine.json`, `sed -n '1p' "-e" "w ${file}" mine.json`, `sed -n 1p --expression="w ${file}" mine.json`, `tree -o ${file} .`, `tree "-o" ${file} .`, `tree -"ao" ${file} .`, `tree --output ${file} .`,
    `O=-o; tree $O ${file} .`, `tree {-o,${file}} .`, `tree -R -L 1 ${dir}`, `cat mine.json | less -o ${file}`, `cat mine.json | less --log-file=${file}`, `file -C -m ${file}`, `find ${dir} -name x "-delete"`], 'deny', { ...LOCK, reason: /passed the check for secrets/ });
  await every([`sed -n '1,5p' ${file}`, `sed -n '$p' $HOME/.claude/state/second-pc-setup/0123456789abcdef-sent.json`, `tree ${dir}`, `tree -a -L 2 --noreport ${dir}`, `less -N ${file}`, `file ${file}`, `find ${dir} -name '*.json'`, `diff ${file} mine.json`], 'allow', LOCK);
});
