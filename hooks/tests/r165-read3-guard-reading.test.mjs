// 2026-12-22 (third review of 1.6.5): what the two guards let through because a text was read only in part: a quote inside
// a text block, a command over two lines, a command deeper than a limit, a program nobody can name, and a part whose folder
// is not known. The real hooks get synthetic PreToolUse input on a temporary repository; no command under test is ever run.
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read3-reading-'));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 }); } catch { /* temp dir */ } });
const state = path.join(root, 'state'), work = path.join(root, 'work');
fs.mkdirSync(state); fs.mkdirSync(path.join(work, 'src'), { recursive: true });
// Every git command names its temporary repository in full.
const gitIn = (...args) => execFileSync('git', ['-C', work, ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
gitIn('init', '-q', '-b', 'feature');
gitIn('config', 'user.name', 'walk'); gitIn('config', 'user.email', 'walk@example.com');
fs.writeFileSync(path.join(work, 'src', 'b.js'), 'module.exports = 1;\n');
gitIn('add', 'src/b.js'); gitIn('commit', '-q', '-m', 'test: seed');
fs.writeFileSync(path.join(work, 'key.txt'), 'id = AK' + 'IA' + 'Z'.repeat(16) + '\n');   // no real key: the shape only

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
    child.stdin.end(JSON.stringify({ session_id: 'r165-read3', cwd: work, tool_name: tool, hook_event_name: 'PreToolUse', tool_input: { command } }));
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
  await Promise.all([next(), next(), next()]);
  assert.deepEqual(wrong, [], 'expected ' + wanted + ' for each');
}
const PS = { tool: 'PowerShell' }, SCAN = { hook: 'precommit-guard.js' }, PS_SCAN = { ...PS, ...SCAN };
const PUSH = 'git push origin HEAD:main', AS_PUSH = /targets `main`|before it publishes|cannot be read|push cannot be checked/;

test('a quote inside a text block, or a command over two lines, hides nothing that follows', async () => {
  await every([`$m = @'\nfix: don't crash\n'@\n${PUSH}`], 'deny', AS_PUSH, PS);
  await every([`echo it\\'s; ${PUSH}`, `echo $'a\\'b'; ${PUSH}`, `cat <<'E-F'\nit's\nE-F\n${PUSH}`, 'gh pr \\\n  merge 5 --squash'], 'deny');
  await every(['kubectl -n prod \\\n  delete deployment web', 'docker compose -f a.yml \\\n  down -v'], 'ask');
  await every(["$m = @'\nfix: don't crash\n'@\ngit commit -m x key.txt"], 'deny', null, PS_SCAN);
  await every(["cat > n.txt <<'END-NOTE'\nit's\nEND-NOTE\ngit commit -m x key.txt"], 'deny', null, SCAN);
});

test('a push however deep in blocks and shells is seen, and what is too deep to read is refused', async () => {
  const blocks = (n, inner) => '1..2 | % { '.repeat(n) + inner + ' }'.repeat(n);
  await every([blocks(4, `cmd /c "${PUSH}"`), blocks(5, `bash -c "${PUSH}"`), blocks(12, PUSH), blocks(80, PUSH)], 'deny', null, PS);
  await every(['eval '.repeat(12) + PUSH], 'deny');
  await every([blocks(12, 'Write-Host $_')], 'allow', null, PS);
});

test('a block in a text for another machine is read, whichever tool sends it', async () => {
  await every([`ssh pc "Get-Item x | ForEach-Object { ${PUSH} }"`], 'deny', /targets `main`/);
  await every(['ssh pc "Get-Item x | ForEach-Object { git commit -m x }"'], 'ask', /another machine/, SCAN);
});

test('a write or a commit in a part with no known folder is judged against the last known one', async () => {
  await every(['Start-Job { Set-Content src/b.js x }', 'Invoke-Command { Set-Content src/b.js x }', '1..2 | ForEach-Object { cd src; Set-Content b.js x }'], 'deny', /Edit tool/, PS);
  await every(['fix() { cd src && sed -i s/1/2/ b.js; }; fix'], 'deny', /Edit tool/);
  await every(['Start-Process git -ArgumentList "commit -m x key.txt"', 'Start-Job { git commit -m x key.txt }'], 'deny', null, PS_SCAN);
  await every(['Start-Process git -ArgumentList "commit -m x"'], 'ask', null, PS_SCAN);   // nothing staged, so nothing found: still a question
});

test('a git command held in a variable that only a body sets cannot be read, so it is refused', async () => {
  await every(["switch ($x) {\n  1 { $a = 'commit','-m','x'; & git $a }\n}", "for ($i=0; $i -lt 3; $i++) { $a = @('push','origin','HEAD:main'); git @a }"], 'deny', AS_PUSH, PS);
  await every(["$a = @('log','-1'); if ($x) { git @a }"], 'allow', null, PS);
});

test('a stop that reaches claude or codex through their package folder asks', async () => {
  await every(['pkill -f node_modules/@anthropic-ai', 'pkill -f node_modules/@openai', 'pgrep -f node_modules/@openai | xargs kill', 'pkill -f node_modules/.bin/c'], 'ask', /stops programs by name/);
  await every(['pkill -f node_modules/.bin/vite', 'pkill -f "webpack serve"'], 'allow');
});

test('the usual activation files keep the folder known; any other loaded file does not', async () => {
  await every(['source .venv/bin/activate && pytest -q && git commit -m x', '. "$HOME/.nvm/nvm.sh" && nvm use 20 && git commit -m x', 'source ~/miniconda3/bin/activate web && git commit -m x'], 'allow', null, SCAN);
  await every(['. .\\.venv\\Scripts\\Activate.ps1; pytest -q; git commit -m x'], 'allow', null, PS_SCAN);
  await every(['source ./x.sh; git commit -m x', "echo 'cd ../other' > .venv/bin/activate; source .venv/bin/activate; git commit -m x", 'NVM_DIR=../other; . "$NVM_DIR/nvm.sh"; git commit -m x'], 'ask', null, SCAN);
});

test('a pipe goes on through a block: a tool\'s output passes, a typed text does not', async () => {
  await every(['npx prettier src/b.js | ForEach-Object { $_ } | Out-File src/b.js'], 'allow', null, PS);
  await every(["'typed' | ForEach-Object { $_ } | Out-File src/b.js"], 'deny', /Edit tool/, PS);
});

test('lines printed by sed may stand in the text of a pull request; the refusal of a script names --body-file', async () => {
  const pr = (inner) => `gh pr create --draft --base develop --title x --body "$(${inner})"`;
  const d = await decide(pr("sed -n '1,20p' notes.md"), 'Bash', 'policy-guard.js');
  assert.doesNotMatch(d.reason, /before it publishes/);
  await every([pr("sed -n -i '1,20p' notes.md"), pr("sed -n 'w out.txt' notes.md"), pr("sed 's/a/b/' notes.md")], 'deny', /before it publishes[\s\S]*--body-file/);
});

test('a program nobody can name: a push behind it is refused, and ordinary use passes', async () => {
  await every([`cmd=(${PUSH}); "\${cmd[@]}"`, `run() { "$@"; }; run ${PUSH}`, `run() { local c="$1"; shift; "$c" "$@"; }; run ${PUSH}`, '"$GIT" push origin HEAD:main', '$(which git) push origin HEAD:main', `$(echo ${PUSH})`], 'deny');
  await every(['& (Get-Command git) push origin HEAD:main', '$g = (Get-Command git).Source; & $g push origin HEAD:main', `function Send-It { param($x) ${PUSH} }; Send-It 1`, `function Send-It { return ${PUSH} }; Send-It`, `'${PUSH}' | iex`, "('git {0} origin HEAD:main' -f 'push') | iex"], 'deny', null, PS);
  await every(['run() { echo "+ $*"; "$@"; }; run npm test; run git status', 'log() { echo "[x] $*"; }; log git push done', '"$PY" manage.py migrate', '$RUNNER up -d', '"$NODE" scripts/build.mjs --release', '$(npm bin)/eslint src', '$(ls); echo push'], 'allow');
  await every(['& (Join-Path $PSScriptRoot "run.ps1") -Watch', '& (Get-Command node) scripts/build.mjs','$env:NODE_ENV = "test"; & $npm run build', 'function Get-It { return git status }; Get-It'], 'allow', null, PS);
});
