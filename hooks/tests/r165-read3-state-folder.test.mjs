// 2026-12-22 (third review of 1.6.5): Sanad's list of the commits that passed the check for secrets could still be written by a
// path put together from pieces, and by what unpacks or copies into the state folder. The real hook gets synthetic input; no
// command under test is ever run.
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read3-state-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* the temp cleaner */ } });
const home = path.join(root, 'home'), state = path.join(home, '.claude', 'state'), repo = path.join(root, 'repo');
for (const d of [path.join(root, 'locks'), path.join(state, 'second-pc-setup'), path.join(repo, 'src')]) fs.mkdirSync(d, { recursive: true });
execFileSync('git', ['-C', repo, 'init', '-q'], { windowsHide: true });
const env = { ...process.env, SANAD_CHECK_LOCK_DIR: path.join(root, 'locks'), SANAD_STATE_DIR: state, HOME: home, USERPROFILE: home };
function answers(wanted, tool, commands) {
  const wrong = [];
  for (const command of commands) {
    const run = spawnSync(process.execPath, [path.join(hooks, 'check-lock-guard.js')], { input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's-1', tool_name: tool, tool_input: { command }, cwd: repo }), encoding: 'utf8', windowsHide: true, env });
    assert.equal(run.status, 0, run.stderr);
    const said = (run.stdout.trim() ? JSON.parse(run.stdout) : {}).hookSpecificOutput || {}, is = said.permissionDecision || 'allow';
    if (is !== wanted || (wanted === 'deny' && !/passed the check for secrets/.test(said.permissionDecisionReason))) wrong.push(command + '\n    -> ' + is + ' ' + (said.permissionDecisionReason || ''));
  }
  assert.deepEqual(wrong, [], 'expected ' + wanted + ' for each');
}

test('nothing is copied, unpacked or written into the state folder, and a path in pieces does not hide it', () => {
  answers('deny', 'Bash', ['rsync -a forged/ ~/.claude/state/', 'tar -xf f.tar -C ~/.claude/state', 'tar -xf f.tar --directory=$HOME/.claude/state', 'unzip -o f.zip -d ~/.claude/state', 'cd ~/.claude/state && tar -xf ../../f.tar',
    'cd ~/.claude/state; d=second-pc; cp ~/a "$d-setup/x"', 'S=~/.claude/state; rsync -a made/ $S/', 'rm -rf ~/.claude/state', 'cp a.json second-pc-setup/a.json',
    "node -e \"const p=require('path'),o=require('os');require('fs').writeFileSync(p.join(o.homedir(),'.claude','state','second-pc'+'-setup','x.json'),'1')\"",
    "python - <<'E'\nimport pathlib\n(pathlib.Path.home()/'.claude'/'state'/('second-pc'+'-setup')/'x').write_text('1')\nE"]);
});
test('the same in PowerShell', { skip: process.platform !== 'win32' && 'Windows paths' }, () => {
  answers('deny', 'PowerShell', ['robocopy forged "$HOME\\.claude\\state" /E', 'Expand-Archive f.zip -DestinationPath "$HOME\\.claude\\state"']);
  answers('allow', 'PowerShell', ['Get-ChildItem "$HOME\\.claude\\state\\second-pc-setup"']);
});
test('reads, texts, Sanad\'s own script and files beside the folder go on as before', () => {
  answers('allow', 'Bash', ['ls -la ~/.claude/state', 'cat ~/.claude/state/second-pc-setup/0123456789abcdef-sent.json | head -5', 'git grep -n "state/second-pc-setup" -- hooks', 'grep -rn second-pc-setup hooks', 'node scripts/remote/second-pc-setup.mjs run .',
    'git add scripts/remote/second-pc-setup.mjs && git commit -m "fix: keep second-pc-setup closed"', 'terraform state list', 'mkdir -p src/state && cp a.js src/state/', 'cp made.json ~/.claude/state/other.json', 'mkdir -p ~/.claude/state/mine',
    "node -e \"console.log(require('fs').readFileSync(require('os').homedir()+'/.claude/state/other.json','utf8'))\"", "cat > notes.md <<'E'\nthe second-pc-setup folder keeps the list\nE"]);
});
