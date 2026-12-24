// 2026-12-22 (owner, 1.6.5): the commit guard and the check of what goes to the second PC read one list of secret texts
// (hooks/lib/secret-patterns.cjs). A package registry's login, as .npmrc keeps it (no quotes), was in neither. The real hook
// runs on real staged files; every value is made up and put together here.
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const hooks = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read2-login-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* the temp cleaner */ } });
let n = 0;
function decide(files, hook = path.join(hooks, 'precommit-guard.js')) {
  const cwd = path.join(root, 'repo' + (++n)), git = (...a) => execFileSync('git', ['-C', cwd, ...a], { windowsHide: true, stdio: 'ignore' });
  fs.mkdirSync(cwd);
  git('init', '-q');
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(cwd, f), text);
  git('add', '-A');
  const r = spawnSync(process.execPath, [hook], { encoding: 'utf8', windowsHide: true, input: JSON.stringify({ cwd, session_id: 'read2', tool_name: 'Bash', hook_event_name: 'PreToolUse', tool_input: { command: 'git commit -q -m x' } }) });
  const h = r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput : {};
  return { decision: h.permissionDecision || 'allow', reason: h.permissionDecisionReason || '' };
}
const NPM = 'npm' + '_' + 'a1B2'.repeat(9), PLAIN = 'made' + 'Up' + 'Value4Tests';

test('[1.6.5 read 2] a commit that adds a package registry login is refused, and the value is not shown; a variable is no login', () => {
  for (const line of [`//registry.example.com/:_authToken=${NPM}`, `//npm.example.com/:_authToken=${PLAIN}`, `//npm.example.com/:_password = "${PLAIN}"`, `token ${NPM}`]) {
    const d = decide({ '.npmrc': line + '\n' });
    assert.equal(d.decision, 'deny', line.slice(0, 30));
    assert.match(d.reason, /an npm token|a package registry login/);
    assert.ok(!d.reason.includes(PLAIN) && !d.reason.includes(NPM));
  }
  for (const line of ['//registry.example.com/:_authToken=${NPM_TOKEN}', '//registry.example.com/:_authToken=<your-token>', 'registry=https://registry.example.com/', '//registry.example.com/:always-auth=true']) assert.equal(decide({ '.npmrc': line + '\n' }).decision, 'allow', line);
});

test('[1.6.5 read 2] without its list of secrets the guard refuses the commit', () => {
  const copy = path.join(root, 'hooks');
  fs.cpSync(path.join(hooks, 'lib'), path.join(copy, 'lib'), { recursive: true });
  fs.copyFileSync(path.join(hooks, 'precommit-guard.js'), path.join(copy, 'precommit-guard.js'));
  assert.equal(decide({ 'a.txt': 'x\n' }, path.join(copy, 'precommit-guard.js')).decision, 'allow', 'control');
  fs.rmSync(path.join(copy, 'lib', 'secret-patterns.cjs'), { force: true });
  const d = decide({ 'a.txt': 'x\n' }, path.join(copy, 'precommit-guard.js'));
  assert.equal(d.decision, 'deny');
  assert.match(d.reason, /secret-patterns\.cjs/);
});
