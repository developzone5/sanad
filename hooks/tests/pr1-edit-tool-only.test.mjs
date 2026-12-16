// 2026-12-11 (owner, PR 1 item 4): CLAUDE.md "edit files with the Edit tool only, never through scripts" is enforced by
// policy-guard: a shell command that writes a code file git tracks is refused; deletes, renames, touch, git, formatters,
// package managers, Sanad's own scripts, new (untracked) files, ignored files and places outside the project stay as
// they were. The real hook runs on synthetic PreToolUse input; no command under test is ever executed. Each test owns a
// fresh repository in its own temp folder.
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pluginRoot = path.resolve(hooks, '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr1-edit-tool-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const state = path.join(root, 'state');
fs.mkdirSync(state);
const fakeTemp = path.join(root, 'faketemp');
fs.mkdirSync(fakeTemp);
const slash = (p) => p.replace(/\\/g, '/');
const gitIn = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

let n = 0;
function repo() {
  const dir = path.join(root, 'repo' + (++n));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  gitIn(dir, 'init', '-q');
  fs.writeFileSync(path.join(dir, 'src', 'app.js'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(dir, 'src', 'util.py'), 'x = 1\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), 'build/\n');
  fs.mkdirSync(path.join(dir, 'build'));
  fs.writeFileSync(path.join(dir, 'build', 'out.js'), 'ignored\n');
  fs.writeFileSync(path.join(dir, 'src', 'fresh.js'), 'new, not yet added\n');
  gitIn(dir, 'add', 'src/app.js', 'src/util.py', '.gitignore');
  return dir;
}

function decide(command, cwd, { tool = 'Bash', env = {} } = {}) {
  const input = JSON.stringify({ session_id: 'pr1-edit-tool-session', cwd, tool_name: tool, hook_event_name: 'PreToolUse', tool_input: { command } });
  const r = spawnSync(process.execPath, [path.join(hooks, 'policy-guard.js')], {
    input, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, SANAD_STATE_DIR: state, TEMP: fakeTemp, TMP: fakeTemp, TMPDIR: fakeTemp, ...env },
  });
  assert.equal(r.status, 0, r.stderr);
  if (!r.stdout.trim()) return { decision: 'allow', reason: '' };
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  return { decision: out.permissionDecision, reason: out.permissionDecisionReason };
}
const EDIT_TOOL = /Edit .*with the Edit tool, not a shell command \(CLAUDE\.md: edit files with the Edit tool only\)\./;

test('[item 4] sed -i on a tracked code file is refused, naming the file', () => {
  const dir = repo();
  const d = decide('sed -i s/1/2/ src/app.js', dir);
  assert.equal(d.decision, 'deny', d.reason);
  assert.match(d.reason, /^Blocked by policy-guard: Edit src\/app\.js with the Edit tool/);
});

test('[item 4] a redirection, tee and a heredoc over a tracked code file are refused', () => {
  const dir = repo();
  for (const c of ['echo x > src/app.js', 'echo x >> src/app.js', 'echo x | tee src/app.js', 'cat > src/app.js <<EOF\nmodule.exports = 2;\nEOF']) {
    const d = decide(c, dir);
    assert.equal(d.decision, 'deny', c + ' -> ' + d.reason);
    assert.match(d.reason, EDIT_TOOL, c);
  }
});

test('[item 4] cp over a tracked code file is refused', () => {
  const dir = repo();
  const d = decide('cp build/out.js src/app.js', dir);
  assert.equal(d.decision, 'deny', d.reason);
  assert.match(d.reason, EDIT_TOOL);
});

test('[item 4] PowerShell Set-Content over a tracked code file is refused', () => {
  const dir = repo();
  const d = decide("Set-Content -Path src/app.js -Value 'x'", dir, { tool: 'PowerShell' });
  assert.equal(d.decision, 'deny', d.reason);
  assert.match(d.reason, EDIT_TOOL);
});

// Each test below holds one refused write first, so every test is red on the code before item 4; the allowed cases
// beside it prove that the rule stays narrow.
function refused(command, dir, opts) {
  const d = decide(command, dir, opts);
  assert.equal(d.decision, 'deny', command + ' -> ' + d.reason);
  assert.match(d.reason, EDIT_TOOL, command);
}

test('[item 4] an interpreter that writes a tracked code file is refused; one that only reads it is not', () => {
  const dir = repo();
  for (const c of [
    `node -e "require('fs').writeFileSync('src/app.js', 'x')"`,
    "python3 - <<EOF\nopen('src/util.py', 'w').write('x = 2')\nEOF",
    'perl -pi -e s/1/2/ src/app.js',
  ]) refused(c, dir);
  const d = decide(`node -e "const fs=require('fs'); fs.writeFileSync('notes.txt', fs.readFileSync('src/app.js'))"`, dir);
  assert.equal(d.decision, 'allow', d.reason);
  assert.equal(decide(`node -e "console.log(require('fs').readFileSync('src/app.js','utf8'))"`, dir).decision, 'allow');
});

test('[item 4] a write over the tracked file is refused, while deletes, renames, touch and git keep their old answers', () => {
  const dir = repo();
  refused('echo x > src/app.js', dir);
  for (const c of ['mv src/app.js src/main.js', 'git mv src/app.js src/main.js', 'touch src/app.js', 'git checkout -- src/app.js', 'git status --short', 'cat src/app.js']) {
    const d = decide(c, dir);
    assert.doesNotMatch(d.reason, EDIT_TOOL, c);
    assert.notEqual(d.decision, 'deny', c + ' -> ' + d.reason);
  }
  const rm = decide('rm src/app.js', dir);
  assert.doesNotMatch(rm.reason, EDIT_TOOL);
});

test('[item 4] a tracked file is refused; a new untracked file, an ignored file, the temp folder and /dev/null may be written', () => {
  const dir = repo();
  refused('echo x > src/app.js', dir);
  for (const c of ['echo x > src/fresh.js', 'echo x > src/brand-new.js', 'echo x > build/out.js', 'echo x > /dev/null', `echo x > ${slash(path.join(fakeTemp, 'scratch.js'))}`]) {
    const d = decide(c, dir);
    assert.equal(d.decision, 'allow', c + ' -> ' + d.reason);
  }
});

test('[item 4] sed -i is refused; formatters, package managers and Sanad\'s own node scripts are not', () => {
  const dir = repo();
  refused('sed -i s/a/b/ src/app.js', dir);
  for (const c of ['npx prettier --write src/app.js', 'npm install', 'dotnet format', `node ${slash(path.join(pluginRoot, 'skills', 'gate', 'scripts', 'evidence.mjs'))} --help > src/app.js`]) {
    const d = decide(c, dir);
    assert.doesNotMatch(d.reason, EDIT_TOOL, c);
  }
});

test('[item 4] the commands inside a bash -c wrapper are judged', () => {
  const dir = repo();
  const d = decide(`bash -c "sed -i s/1/2/ src/app.js"`, dir);
  assert.equal(d.decision, 'deny', d.reason);
  assert.match(d.reason, EDIT_TOOL);
});

test('[item 4] a tracked code file is refused; a tracked non-code file (a .md doc) may be written by a command', () => {
  const dir = repo();
  fs.writeFileSync(path.join(dir, 'README.md'), '# r\n');
  gitIn(dir, 'add', 'README.md');
  refused('echo more >> src/app.js', dir);
  assert.equal(decide('echo more >> README.md', dir).decision, 'allow');
});

test('[item 4] a move, dd, truncate or patch onto a tracked code file is refused; a rename away from it is not', () => {
  const dir = repo();
  for (const c of ['mv build/out.js src/app.js', 'mv -f src/fresh.js src/app.js', 'dd if=build/out.js of=src/app.js', 'truncate -s 0 src/app.js', 'patch src/app.js fix.diff']) refused(c, dir);
  const d = decide('mv src/app.js src/main.js', dir);
  assert.doesNotMatch(d.reason, EDIT_TOOL);
});

test('[item 4] a redirection of git, a package manager or a dry-run push onto a tracked code file is refused', () => {
  const dir = repo();
  for (const c of ['git show HEAD:src/app.js > src/app.js', 'echo x > src/app.js; git push --dry-run origin HEAD', 'echo x > src/app.js; gh api repos/o/r/pulls']) refused(c, dir);
});

// 2026-12-12 (owner, PR 1 live try): "It refuses only a hand rewrite of a code file from the shell"; a build that
// writes generated files is a real tool. A tool's output sent into a tracked file passes; typed text stays refused.
test('[item 4] a generator or build writing its output into a tracked code file passes; text typed by hand does not', () => {
  const dir = repo();
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.writeFileSync(path.join(dir, 'scripts', 'gen.mjs'), 'console.log(1);\n');
  for (const [c, tool] of [
    ['npx openapi-typescript api.yaml > src/app.js'],
    ['npm run --silent gen > src/app.js'],
    ['node scripts/gen.mjs > src/app.js'],
    ['protoc api.proto --js_out=. > src/app.js'],
    ['npx gen api.yaml | tee src/app.js'],
    ['npx openapi-typescript api.yaml | Out-File src/app.js', 'PowerShell'],
  ]) {
    const d = decide(c, dir, tool ? { tool } : undefined);
    assert.equal(d.decision, 'allow', c + ' -> ' + d.reason);
  }
  for (const [c, tool] of [
    ["'x' | Set-Content src/app.js", 'PowerShell'],
    ['$t | Out-File src/app.js', 'PowerShell'],
    ['node -e "console.log(1)" > src/app.js'],
    ['node scripts/gen.mjs | sed s/a/b/ > src/app.js'],
    ['echo x | npx prettier --stdin-filepath a.js > src/app.js'],
    ['python3 - > src/util.py <<EOF\nprint(1)\nEOF'],
  ]) refused(c, dir, tool ? { tool } : undefined);
});

test('[item 4] the same write is refused alone, and a command that also pushes keeps the push guard\'s own answer', () => {
  const dir = repo();
  refused('echo x > src/app.js', dir);
  const d = decide('echo x > src/app.js && git push origin HEAD', dir);
  assert.doesNotMatch(d.reason, EDIT_TOOL);
});
