// 2026-12-12 (Codex review of PR 1, findings F1 and F13-F19): policy-guard's answers while Sanad is off and its
// "Edit tool only" rule. The real hook runs on synthetic PreToolUse input in temporary repositories; no command under
// test is executed. SANAD_STATE_DIR and the temp folder are the test's own; the real ~/.claude/state is never touched.
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr1-codex-policy-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const fakeTemp = path.join(root, 'faketemp');
fs.mkdirSync(fakeTemp);
const SESSION = 'pr1-codex-policy-session';
const gitIn = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

let n = 0;
function repo() {
  const dir = path.join(root, 'repo' + (++n));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  gitIn(dir, 'init', '-q');
  gitIn(dir, 'config', 'user.email', 't@example.com');
  gitIn(dir, 'config', 'user.name', 't');
  for (const f of ['app.js', 'my app.js', 'gone.js']) fs.writeFileSync(path.join(dir, 'src', f), 'module.exports = 1;\n');
  gitIn(dir, 'add', 'src/app.js', 'src/my app.js', 'src/gone.js');
  gitIn(dir, 'commit', '-q', '-m', 'init');
  fs.rmSync(path.join(dir, 'src', 'gone.js'));   // tracked, missing from the working tree
  return dir;
}
function stateDir(off, cwd) {
  const dir = fs.mkdtempSync(path.join(root, 'state-'));
  if (off) {
    const r = spawnSync(process.execPath, [path.join(hooks, 'sanad-switch.js')], {
      input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: SESSION, cwd, prompt: 'do not use Sanad' }),
      encoding: 'utf8', windowsHide: true, env: { ...process.env, SANAD_STATE_DIR: dir },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Sanad is off/);
  }
  return dir;
}
function decide(command, cwd, { tool = 'Bash', state } = {}) {
  const input = JSON.stringify({ session_id: SESSION, cwd, tool_name: tool, hook_event_name: 'PreToolUse', tool_input: { command } });
  const r = spawnSync(process.execPath, [path.join(hooks, 'policy-guard.js')], {
    input, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, SANAD_STATE_DIR: state || stateDir(false, cwd), TEMP: fakeTemp, TMP: fakeTemp, TMPDIR: fakeTemp },
  });
  assert.equal(r.status, 0, r.stderr);
  if (!r.stdout.trim()) return { decision: 'allow', reason: '' };
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  return { decision: out.permissionDecision, reason: out.permissionDecisionReason };
}
const EDIT_TOOL = /with the Edit tool, not a shell command/;
function refused(command, dir, opts) {
  const d = decide(command, dir, opts);
  assert.equal(d.decision, 'deny', command + ' -> ' + d.reason);
  assert.match(d.reason, EDIT_TOOL, command);
}

test('[codex 109 F1] while Sanad is off, a gh api write, a workflow run and a repo delete keep main\'s answers', () => {
  const dir = repo();
  const state = stateDir(true, dir);
  for (const [c, want, why] of [
    ['gh api -X POST repos/o/r/actions/workflows/build.yml/dispatches -f ref=main', 'ask', /can trigger a deploy/],
    ['gh api -X POST repos/o/r/deployments -f ref=main', 'ask', /can trigger a deploy/],
    ['gh api -X PUT repos/o/r/topics -f names[]=x', 'ask', /mutating `gh api PUT/],
    ['gh workflow run build.yml', 'ask', /workflow run can deploy/],
    ['gh run rerun 123', 'ask', /workflow run can deploy/],
    ['gh repo delete o/r --yes', 'deny', /destructive/],
  ]) {
    const d = decide(c, dir, { state });
    assert.equal(d.decision, want, c + ' -> ' + d.reason);
    assert.match(d.reason, why, c);
  }
  // Still dropped while off, as the PR intends: a local one-way door that is no publish.
  assert.equal(decide('git reset --hard HEAD', dir, { state }).decision, 'allow');
});

test('[codex 109 F13] a gh pr or gh release read does not lift the write check from the rest of the command', () => {
  const dir = repo();
  for (const c of ['gh pr view 109; echo x > src/app.js', 'gh pr list && echo x > src/app.js', 'gh release view v1; echo x > src/app.js']) refused(c, dir);
});

test('[codex 109 F14] a tracked file after eight new files is still refused', () => {
  const dir = repo();
  refused('printf x | tee a.js b.js c.js d.js e.js f.js g.js h.js src/app.js', dir);
});

test('[codex 109 F15] a tracked code file missing from the working tree is refused', () => {
  const dir = repo();
  refused('echo x > src/gone.js', dir);
  assert.equal(decide('echo x > src/never-tracked.js', dir).decision, 'allow');
});

test('[codex 109 F16] an interpreter writing through createWriteStream is refused', () => {
  const dir = repo();
  refused(`node -e "require('fs').createWriteStream('src/app.js').end('x')"`, dir);
});

test('[codex 109 F17] a quoted tracked file name with a space is refused', () => {
  const dir = repo();
  refused(`node -e "require('fs').writeFileSync('src/my app.js','x')"`, dir);
});

test('[codex 109 F18] reading a tracked file with Path(x).open() while writing a new file passes', () => {
  const dir = repo();
  const c = `python -c "from pathlib import Path; Path('new.js').write_text(Path('src/app.js').open('r').read())"`;
  const d = decide(c, dir);
  assert.equal(d.decision, 'allow', d.reason);
  refused(`python -c "from pathlib import Path; Path('src/app.js').open('w').write('x')"`, dir);
});

test('[codex 109 F19] a redirection of touch, rm or mv onto a tracked code file is refused', () => {
  const dir = repo();
  for (const c of ['touch temp.txt > src/app.js', 'rm -f nothing.txt > src/app.js']) refused(c, dir);
  assert.notEqual(decide('touch src/app.js', dir).decision, 'deny');
});

// 2026-12-12 (re-check of PR 109, new findings 4, 7-12 and 15): typed text written into a tracked code file is refused,
// a tool's output is not.
function passes(command, dir, opts) {
  const d = decide(command, dir, opts);
  assert.equal(d.decision, 'allow', command + ' -> ' + d.reason);
}

test('[recheck 109 N4] a GitHub read sent into a tracked file is a tool\'s output and passes, as on main', () => {
  const dir = repo();
  fs.writeFileSync(path.join(dir, 'settings.json'), '{}\n');
  gitIn(dir, 'add', 'settings.json');
  gitIn(dir, 'commit', '-q', '-m', 'settings');
  for (const c of ['gh pr view 109 --json title > settings.json', 'gh release view v1 --json tagName > settings.json',
    'gh pr view 109 --json title --jq .title > settings.json', 'gh api repos/o/r/contents/x > src/app.js']) passes(c, dir);
  // A template or a jq string is text typed into the command: still a hand rewrite.
  for (const c of [`gh pr view 109 --template 'module.exports = 2;' > src/app.js`, `gh api repos/o/r --jq '"module.exports = 2;"' > src/app.js`]) refused(c, dir);
});

test('[recheck 109 N7] inline interpreter code in an attached form is typed text; a script\'s own arguments are not', () => {
  const dir = repo();
  for (const c of ['node --eval="console.log(1)" > src/app.js', 'python -c"print(1)" > src/app.js', 'node -e"console.log(1)" > src/app.js',
    'node -p1 > src/app.js', 'node --print=1 > src/app.js', 'node -r dotenv/config -e "console.log(1)" > src/app.js']) refused(c, dir);
  for (const c of ['node scripts/gen.mjs -e > src/app.js', 'node scripts/gen.mjs -p x > src/app.js', 'python -m black - > src/app.js']) passes(c, dir);
});

test('[recheck 109 N8] a signed number at the start of a PowerShell pipeline is a typed value', () => {
  const dir = repo();
  for (const c of ['-1 | Out-File src/app.js', '+2 | Set-Content src/app.js', '-1.5 | Out-File src/app.js']) refused(c, dir, { tool: 'PowerShell' });
});

test('[recheck 109 N9] any producer fed by a here-string or a heredoc writes typed text', () => {
  const dir = repo();
  for (const c of ['tee <<< "text" > src/app.js', 'tee > src/app.js <<EOF\ntext\nEOF', 'npx gen <<< "x" > src/app.js',
    'tee <<< "x" | npx prettier --parser babel > src/app.js']) refused(c, dir);
  passes('npx gen > src/app.js', dir);
});

test('[recheck 109 N10] a bare redirection or a no-op program truncating a tracked code file is refused', () => {
  const dir = repo();
  for (const c of ['> src/app.js', ': > src/app.js', 'true > src/app.js', 'false > src/app.js', '>src/app.js', '< api.yaml > src/app.js',
    '< in.txt node -e "console.log(1)" > src/app.js']) refused(c, dir);
  passes(': > new-file.js', dir);
  passes('< api.yaml npx openapi-typescript > src/app.js', dir);
});

test('[recheck 109 N11] a pipe at the end of a line continues the pipeline on the next line', () => {
  const dir = repo();
  refused('echo x |\nnpx prettier --parser babel > src/app.js', dir);
  refused('echo x |\n\nnpx prettier --parser babel > src/app.js', dir);
  passes('npx gen |\nnpx prettier --parser babel > src/app.js', dir);
  const require = createRequire(import.meta.url);
  const { parseCommand } = require(path.join(hooks, 'lib', 'shell-command.cjs'));
  const recs = parseCommand('echo x |\nnpx prettier', { tool: 'Bash', cwd: dir });
  assert.deepEqual(recs[1].pipeFrom.map((r) => r.program), ['echo']);
  assert.equal(recs[1].stdin, 'x');
  // A line that ends without a pipe still ends the pipeline.
  assert.equal(parseCommand('echo x\nnpx prettier', { tool: 'Bash', cwd: dir })[1].pipeFrom, undefined);
});

test('[recheck 109 N12] a comment inside inline code is no write call', () => {
  const dir = repo();
  for (const c of [`node -e "/* createWriteStream('src/app.js') */ console.log(1)"`, `node -e "// writeFileSync('src/app.js', 'x')\nconsole.log(1)"`,
    `python -c "print(1)  # open('src/app.js','w')"`, `python - <<'EOF'\n# open('src/app.js','w').write('x')\nprint(1)\nEOF`]) passes(c, dir);
  refused(`python - <<'EOF'\n# a comment\nopen('src/app.js','w').write('x')\nEOF`, dir);
  for (const c of [`node -e "console.log('// x'); require('fs').writeFileSync('src/app.js', 'x')"`,
    `node -e "/* c */ require('fs').writeFileSync('src/app.js','x')"`, `python -c "x = 5 // 2; open('src/app.js','w').write('x')"`]) refused(c, dir);
});

test('[recheck 109 N15] file names are literal: a name git reads as pathspec magic never drops the other targets', () => {
  const dir = repo();
  refused(`echo x > src/app.js; echo x > 'src/:(bad)x.js'`, dir);
  refused(`echo x > 'src/:(bad)x.js'; echo x > src/app.js`, dir);
  passes(`echo x > 'src/:(bad)x.js'`, dir);
});
