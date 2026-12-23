// 2026-12-22 (owner, 1.6.5): "Copy no login, token, credential or env file." The check before a copy keeps the commits that passed
// in <state>/second-pc-setup/<16 hex>-sent.json, and does not read them again. A tool that wrote a commit there by hand would
// have sent its whole history unchecked. check-lock-guard.js now keeps every tool from writing in that folder; reading stays free.
import '../../skills/gate/tests/safe-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hook = path.join(hooks, 'check-lock-guard.js');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read2-record-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* the temp cleaner */ } });
const slash = (p) => p.replace(/\\/g, '/');
const home = path.join(root, 'home'), state = path.join(home, '.claude', 'state'), folder = path.join(state, 'second-pc-setup'), repo = path.join(root, 'repo');
for (const d of [path.join(root, 'locks'), folder, path.join(repo, 'src')]) fs.mkdirSync(d, { recursive: true });
execFileSync('git', ['-C', repo, 'init', '-q'], { windowsHide: true });
const SENT = '0123456789abcdef-sent.json', FINDS = '0123456789abcdef-finds.json';
for (const f of [SENT, FINDS]) fs.writeFileSync(path.join(folder, f), '{}');

const env = { ...process.env, SANAD_CHECK_LOCK_DIR: path.join(root, 'locks'), SANAD_STATE_DIR: state, HOME: home, USERPROFILE: home };
const ask = (tool_name, tool_input, cwd = repo) => {
  const run = spawnSync(process.execPath, [hook], { input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's-1', tool_name, tool_input, cwd }), encoding: 'utf8', windowsHide: true, env });
  assert.equal(run.status, 0, run.stderr);
  const said = (run.stdout.trim() ? JSON.parse(run.stdout) : {}).hookSpecificOutput || {};
  return { is: said.permissionDecision || 'allow', why: said.permissionDecisionReason || '' };
};
const at = slash(folder);

test('[1.6.5 read 2] no tool writes, moves or replaces the list of commits that passed the check for secrets, by its name, its folder or after a cd; the refusal says why', () => {
  const refused = [
    ['Write', { file_path: path.join(folder, SENT), content: '{}' }],
    ['Edit', { file_path: path.join(folder, FINDS), old_string: '{', new_string: '[' }],
    ['Write', { file_path: path.join(folder, 'fedcba9876543210-sent.json'), content: '{}' }],
    ['Bash', { command: `echo x > ${at}/${SENT}` }],
    ['Bash', { command: `cp made.json "${at}/${FINDS}"` }],
    ['Bash', { command: `node -e "require('fs').writeFileSync('${at}/${SENT}', '{}')"` }],
    ['Bash', { command: `cat ${at}/${SENT}\ncp made.json ${at}/${SENT}` }],
    ['Bash', { command: `cd ${at} && cp ${slash(repo)}/made.json ${SENT}` }],
    ['Bash', { command: `cd ${at} && cp ${slash(repo)}/made/* .` }],
    ['Bash', { command: `cd ${slash(state)} && mv ${slash(repo)}/made second-pc-setup` }],
    ['Bash', { command: `rm -r ${at}` }],
    ['Bash', { command: `cp -r made/. ${at}/` }],
    ['Bash', { command: `cp -r made/. ${slash(state)}/` }],
    ['Bash', { command: `mv ${slash(state)} ${slash(state)}-old && mv made ${slash(state)}` }],
    ['Bash', { command: 'rsync -a made/ "$HOME/.claude/state/second-pc-setup/"' }],
    ['Bash', { command: `sed -i s/a/b/ ${at}/*` }],
    ['Bash', { command: `cp made.json ${SENT}` }, folder],
    ['Bash', { command: 'cp -r ../made/* .' }, folder],
    ['PowerShell', { command: `Set-Content -Path "${folder}\\${SENT}" -Value x` }],
    ['PowerShell', { command: 'Copy-Item made\\* "$env:USERPROFILE\\.claude\\state\\second-pc-setup" -Force' }],
    ['PowerShell', { command: `Rename-Item "${folder}" old` }],
  ];
  for (const [tool, given, cwd] of refused) {
    if (tool === 'PowerShell' && process.platform !== 'win32') continue;
    const r = ask(tool, given, cwd), what = `${tool} ${JSON.stringify(given)}`;
    assert.equal(r.is, 'deny', what);
    assert.match(r.why, /passed the check for secrets/, what);
  }
});

test('[1.6.5 read 2] reading that list stays free, and so do Sanad\'s own scripts and a project file of another name or place', () => {
  assert.equal(ask('Write', { file_path: path.join(folder, SENT), content: '{}' }).is, 'deny', 'control: the list itself is kept');
  const allowed = [
    ['Bash', { command: `cat ${at}/${SENT}` }],
    ['Bash', { command: `ls ${at} 2>/dev/null` }],
    ['Bash', { command: `cd ${at} && ls && cat ${SENT} | head -5` }],
    ['Bash', { command: `cat ${SENT}` }, folder],
    ['Bash', { command: `cd ${slash(repo)}` }, folder],
    ['Bash', { command: 'node scripts/remote/second-pc-setup.mjs run .' }],
    ['Bash', { command: `cp made.json ${slash(state)}/other.json` }],
    ['Bash', { command: `mkdir -p ${slash(state)}/mine` }],
    ['Bash', { command: 'cp a.json src/state.json && git add src/state.json' }],
    ['Write', { file_path: path.join(repo, 'src', SENT), content: '{}' }],
    ['Write', { file_path: path.join(repo, 'src', 'mail-sent.json'), content: '{}' }],
    ['Bash', { command: 'cp a.json src/mail-sent.json' }],
    ['Write', { file_path: path.join(repo, 'second-pc-setup', 'a.json'), content: '{}' }],
    // 2026-12-22 (third review of 1.6.5): `cp a.json second-pc-setup/a.json` stood here as allowed. A shell command that names
    // that folder and is no read is refused now, wherever it says the folder is: a path put together from pieces hid the real
    // one (r165-read3-state-folder.test.mjs). The Write tool above names its whole path, so a project folder stays free there.
  ];
  for (const [tool, given, cwd] of allowed) assert.equal(ask(tool, given, cwd).is, 'allow', `${tool} ${JSON.stringify(given)}`);
});
