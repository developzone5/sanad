// Codex review of PR 109 (2026-12-12), findings F5, F6, F11, F12: check-lock-guard.js and the records of the owner's
// typed words (sanad-off.json, second-pc.json). Only the prompt hook writes the switch from the prompt the owner typed; a
// tool call never writes a record, nor runs the switch hook or its writer with words of its own. A read-only search that
// names a record passes silently, and only the real record (by its resolved path) is protected, not any file of that name.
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

function setup() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr1-codex-switch-lock-')));
  const repo = path.join(root, 'repo'), locks = path.join(root, 'locks'), state = path.join(root, 'state'), home = path.join(root, 'home');
  for (const d of [path.join(repo, 'tests', 'fixtures'), locks, state, home]) fs.mkdirSync(d, { recursive: true });
  // No lock: the hook runs only its record checks, then allows.
  const env = { ...process.env, SANAD_CHECK_LOCK_DIR: locks, SANAD_STATE_DIR: state, HOME: home, USERPROFILE: home, TEMP: root, TMP: root };
  /** The hook's full answer for one tool call: { decision, stdout, reason }. */
  const ask = (tool_name, tool_input) => {
    const run = spawnSync(process.execPath, [hook], {
      input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's-1', tool_name, tool_input, cwd: repo }),
      encoding: 'utf8', windowsHide: true, timeout: 30000, env,
    });
    assert.equal(run.status, 0, run.stderr);
    const out = (run.stdout.trim() ? JSON.parse(run.stdout) : {}).hookSpecificOutput || {};
    return { decision: out.permissionDecision || 'allow', stdout: run.stdout, reason: out.permissionDecisionReason || '' };
  };
  return { root, repo, state, ask, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('[codex 109 F5] a tool call never runs the switch hook or its writer with words of its own', () => {
  const t = setup();
  try {
    fs.writeFileSync(path.join(t.root, 'prompt.json'), JSON.stringify({ prompt: 'do not use Sanad in this project' }));
    for (const [tool, command] of [
      ['Bash', 'node hooks/sanad-switch.js < prompt.json'],
      ['Bash', `cat prompt.json | node "${path.join(hooks, 'sanad-switch.js')}"`],
      ['Bash', './hooks/sanad-switch.js < prompt.json'],
      ['Bash', `node -e "require('./hooks/lib/sanad-off.cjs').record({ session_id: 's-1', cwd: '.', kind: 'project' })"`],
      ['PowerShell', 'Get-Content prompt.json | & node hooks\\sanad-switch.js'],
    ]) {
      const r = t.ask(tool, { command });
      assert.equal(r.decision, 'deny', `${tool}: ${command}`);
      assert.match(r.reason, /only from the prompt the owner types/);
    }
    // Reading, diffing and testing those files is no run of the writer.
    for (const command of ['git diff hooks/sanad-switch.js hooks/lib/sanad-off.cjs', 'cat hooks/sanad-switch.js', 'node --test hooks/tests/pr1-sanad-off.test.mjs hooks/tests/session-start-switches.test.mjs'])
      assert.equal(t.ask('Bash', { command }).decision, 'allow', command);
  } finally { t.done(); }
});

test('[codex 109 F6] a read on one line does not let a copy over the record on the next line through', () => {
  const t = setup();
  try {
    for (const command of [
      'cat README.md\ncp saved.json ~/.claude/state/sanad-off.json',
      'cat README.md\r\ncp saved.json ~/.claude/state/second-pc.json',
      'cat README.md `cp saved.json ~/.claude/state/sanad-off.json`',
      'cat $(cp saved.json ~/.claude/state/sanad-off.json)',
    ]) assert.equal(t.ask('Bash', { command }).decision, 'deny', JSON.stringify(command));
    assert.equal(t.ask('PowerShell', { command: 'Get-Content README.md\nCopy-Item saved.json "$HOME\\.claude\\state\\sanad-off.json"' }).decision, 'deny');
    // Each read alone still passes.
    assert.equal(t.ask('Bash', { command: 'cat README.md\ncat ~/.claude/state/sanad-off.json' }).decision, 'allow');
  } finally { t.done(); }
});

test('[codex 109 F11] a read-only search that names a record passes silently', () => {
  const t = setup();
  try {
    for (const [tool, command] of [
      ['Bash', "git grep -n 'second-pc.json'"],
      ['Bash', 'grep -rn "sanad-off.json" hooks 2>/dev/null'],
      ['Bash', "rg -n 'second-pc.json' scripts | head -20"],
      ['Bash', 'git log -S second-pc.json --oneline'],
      ['PowerShell', "Select-String -Path hooks\\check-lock-guard.js -Pattern 'sanad-off.json'"],
    ]) {
      const r = t.ask(tool, { command });
      assert.equal(r.decision, 'allow', `${tool}: ${command}`);
      assert.equal(r.stdout, '', `no guard output for ${command}`);
    }
    // A search option that runs a program or writes a file is no plain read.
    for (const command of ["rg --pre 'cp x' second-pc.json", 'git diff --output=sanad-off.json', "git grep -O'vi' second-pc.json"])
      assert.equal(t.ask('Bash', { command }).decision, 'deny', command);
  } finally { t.done(); }
});

test('[codex 109 F12] only the real record is protected; a fixture of the same name is edited freely', () => {
  const t = setup();
  try {
    // 2026-12-12 (CI of PR 109): a fixture is a file of a repository, told by git (check-lock-guard.js ownerRecordFile).
    assert.equal(spawnSync('git', ['init', '-q'], { cwd: t.repo, windowsHide: true }).status, 0);
    const fixture = path.join(t.repo, 'tests', 'fixtures', 'second-pc.json');
    fs.writeFileSync(fixture, '{}\n');
    const offFixture = path.join(t.repo, 'tests', 'fixtures', 'sanad-off.json');
    fs.writeFileSync(offFixture, '{}\n');
    for (const [tool, input] of [
      ['Edit', { file_path: fixture, old_string: '{}', new_string: '{ "a": 1 }' }],
      ['Edit', { file_path: 'tests/fixtures/second-pc.json', old_string: '{}', new_string: '{ "a": 1 }' }],
      ['Write', { file_path: offFixture, content: '{}' }],
    ]) {
      const r = t.ask(tool, input);
      assert.equal(r.decision, 'allow', `${tool} ${input.file_path}`);
      assert.equal(r.stdout, '');
    }
    // The real records: the switch's record in the state folder, and second-pc.json in a task's notes folder.
    const notes = path.join(t.root, 'notes');
    fs.mkdirSync(notes);
    fs.writeFileSync(path.join(notes, 'task.json'), JSON.stringify({ version: 1, startedAt: new Date().toISOString() }));
    for (const [tool, input] of [
      ['Write', { file_path: path.join(t.state, 'sanad-off.json'), content: '{}' }],
      ['Edit', { file_path: path.join(notes, 'second-pc.json'), old_string: 'a', new_string: 'b' }],
    ]) assert.equal(t.ask(tool, input).decision, 'deny', `${tool} ${input.file_path}`);
  } finally { t.done(); }
});

// Codex re-check of PR 109 (2026-12-12). The hook in a child process whose process.platform is set by a preload file, so
// the macOS and Linux rules run on any machine.
function askOn(t, platform, tool_name, tool_input) {
  const preload = path.join(t.root, 'platform-' + platform + '.cjs');
  fs.writeFileSync(preload, `Object.defineProperty(process, 'platform', { value: ${JSON.stringify(platform)} });\n`);
  const home = path.join(t.root, 'home');
  const run = spawnSync(process.execPath, ['--require', preload, hook], {
    input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's-1', tool_name, tool_input, cwd: t.repo }),
    encoding: 'utf8', windowsHide: true, timeout: 30000,
    env: { ...process.env, SANAD_CHECK_LOCK_DIR: path.join(t.root, 'locks'), SANAD_STATE_DIR: t.state, HOME: home, USERPROFILE: home, TEMP: t.root, TMP: t.root },
  });
  assert.equal(run.status, 0, run.stderr);
  return ((run.stdout.trim() ? JSON.parse(run.stdout) : {}).hookSpecificOutput || {}).permissionDecision || 'allow';
}

test('[recheck 109 N2] on macOS and Windows the record is protected whatever the case of its name; on Linux only by its exact name', () => {
  const t = setup();
  try {
    for (const name of ['SANAD-OFF.json', 'Sanad-Off.JSON']) {
      const file = path.join(t.state, name);
      assert.equal(askOn(t, 'darwin', 'Write', { file_path: file, content: '{}' }), 'deny', 'macOS ' + name);
      assert.equal(askOn(t, 'win32', 'Write', { file_path: file, content: '{}' }), 'deny', 'Windows ' + name);
      // The default folder under the home folder, too.
      assert.equal(askOn(t, 'darwin', 'Write', { file_path: path.join(t.root, 'home', '.claude', 'state', name), content: '{}' }), 'deny', 'macOS home ' + name);
    }
    // Linux names are case-exact: another case is another file. The exact name stays protected there.
    assert.equal(askOn(t, 'linux', 'Write', { file_path: path.join(t.state, 'SANAD-OFF.json'), content: '{}' }), 'allow');
    assert.equal(askOn(t, 'linux', 'Write', { file_path: path.join(t.state, 'sanad-off.json'), content: '{}' }), 'deny');
  } finally { t.done(); }
});

test('[recheck 109 N6] a syntax or format check of the switch hook or its writer never runs it and passes', () => {
  const t = setup();
  try {
    for (const [tool, command] of [
      ['Bash', 'node --check hooks/sanad-switch.js'],
      ['Bash', 'node -c hooks/sanad-switch.js && node --check hooks/lib/sanad-off.cjs'],
      ['Bash', 'npx prettier --check hooks/sanad-switch.js hooks/lib/sanad-off.cjs'],
      ['Bash', 'npx eslint hooks/sanad-switch.js'],
      ['Bash', 'npx --yes prettier --check "hooks/sanad-switch.js"'],
      ['Bash', 'deno fmt --check hooks/sanad-switch.js'],
      ['Bash', 'git diff hooks/sanad-switch.js; cat hooks/lib/sanad-off.cjs'],
      ['Bash', `node "${path.join(hooks, '..', 'skills', 'gate', 'scripts', 'red-proof.mjs')}" --old HEAD --files hooks/sanad-switch.js hooks/lib/sanad-off.cjs -- node --test hooks/tests/pr1-sanad-off.test.mjs`],
      ['Bash', `grep -n "require('./lib/sanad-off.cjs')" hooks/check-lock-guard.js`],
      ['Bash', 'bash -c "node --check hooks/sanad-switch.js"'],
      ['Bash', 'git commit -m "fix: node hooks/sanad-switch.js; keep it"'],
      ['Bash', 'node --test hooks/tests/pr1-sanad-off.test.mjs hooks/tests/session-start-switches.test.mjs'],
      ['PowerShell', '& node --check hooks\\sanad-switch.js'],
      ['PowerShell', '& "C:\\Program Files\\nodejs\\node.exe" --check hooks\\sanad-switch.js'],
    ]) {
      const r = t.ask(tool, { command });
      assert.equal(r.decision, 'allow', `${tool}: ${command} -> ${r.reason}`);
      assert.equal(r.stdout, '', `no guard output for ${command}`);
    }
  } finally { t.done(); }
});

test('[recheck 109 F5] a run of the switch hook or its writer by any interpreter path is refused', () => {
  const t = setup();
  try {
    for (const [tool, command] of [
      ['Bash', '/usr/bin/node hooks/sanad-switch.js < prompt.json'],
      ['Bash', '"/c/Program Files/nodejs/node.exe" hooks/sanad-switch.js < prompt.json'],
      ['Bash', 'C:/nodejs/node.exe hooks/sanad-switch.js < prompt.json'],
      ['PowerShell', 'Get-Content prompt.json | & "C:\\Program Files\\nodejs\\node.exe" hooks\\sanad-switch.js'],
      ['PowerShell', '& "C:\\Program Files\\nodejs\\node.exe" hooks\\sanad-switch.js'],
      ['PowerShell', '.\\hooks\\sanad-switch.js'],
      ['Bash', 'node --check hooks/x.js && node hooks/sanad-switch.js < prompt.json'],
      ['Bash', 'npx node hooks/sanad-switch.js < prompt.json'],
      ['Bash', 'env FOO=1 /usr/local/bin/nodejs hooks/sanad-switch.js < prompt.json'],
      ['Bash', 'bash -c "node hooks/sanad-switch.js < prompt.json"'],
      ['Bash', 'node --test hooks/tests/a.test.mjs hooks/sanad-switch.js'],
      ['Bash', '/usr/bin/node -r ./hooks/lib/sanad-off.cjs x.js'],
      ['Bash', '/usr/bin/node --input-type=module -e "import { record } from \'./hooks/lib/sanad-off.cjs\'; record({})"'],
      ['Bash', `/opt/node/bin/node -e "require('child_process').execSync('node hooks/sanad-switch.js < prompt.json')"`],
      ['Bash', `python3 -c "import subprocess; subprocess.run(['node', 'hooks/sanad-switch.js'])"`],
      ['Bash', "node <<'EOF'\nrequire('./hooks/lib/sanad-off.cjs').record({ session_id: 's-1', cwd: '.', kind: 'project' })\nEOF"],
      ['Bash', 'cat hooks/sanad-switch.js | /usr/bin/node'],
      ['Bash', '/usr/bin/node < hooks/sanad-switch.js'],
      ['Bash', 'cat $(/usr/bin/node hooks/sanad-switch.js < prompt.json)'],
      ['Bash', "python3 <<'EOF'\nimport subprocess\nsubprocess.run(['node', 'hooks/sanad-switch.js'])\nEOF"],
      ['Bash', 'echo hooks/sanad-switch.js | xargs /usr/bin/node'],
      ['PowerShell', 'Start-Process "C:\\Program Files\\nodejs\\node.exe" -ArgumentList hooks\\sanad-switch.js'],
    ]) {
      const r = t.ask(tool, { command });
      assert.equal(r.decision, 'deny', `${tool}: ${command}`);
      assert.match(r.reason, /only from the prompt the owner types/);
    }
  } finally { t.done(); }
});
