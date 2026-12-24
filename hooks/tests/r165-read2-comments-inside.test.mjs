// 2026-12-22 (review of 1.6.5): two ways a push or a commit reached no guard. An apostrophe in a comment opened a quote that
// hid the lines after it, and a command inside `$( … )`, backticks or a PowerShell `( … )` was read as words of another
// one. Also: what `source`, `eval` or Invoke-Expression runs may change the folder a later commit is scanned in. Both real
// hooks get synthetic PreToolUse input on temporary repositories; no command under test is ever run.
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read2-inside-'));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 }); } catch { /* temp dir */ } });
const state = path.join(root, 'state');
fs.mkdirSync(state);
// Every git command names its temporary repository in full.
function gitIn(dir, ...args) {
  assert.ok(path.resolve(dir).startsWith(root + path.sep), 'a folder of this test: ' + dir);
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
}

// The commit guard with a five-minute scan budget, so a busy machine cannot turn its answer (as guard-gaps.test.mjs does).
const copy = path.join(root, 'hooks');
fs.cpSync(path.join(hooks, 'lib'), path.join(copy, 'lib'), { recursive: true });
fs.writeFileSync(path.join(copy, 'precommit-guard.js'),
  fs.readFileSync(path.join(hooks, 'precommit-guard.js'), 'utf8').replace(/^const DEADLINE_MS = \d+;/m, 'const DEADLINE_MS = 300000;'));
const COMMIT = path.join(copy, 'precommit-guard.js'), PUSH = path.join(hooks, 'policy-guard.js');

function repo(name, staged) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  gitIn(dir, 'init', '-q', '-b', 'feature');
  gitIn(dir, 'config', 'user.name', 'walk'); gitIn(dir, 'config', 'user.email', 'walk@example.com'); gitIn(dir, 'config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(dir, 'a.txt'), '1\n');
  gitIn(dir, 'add', 'a.txt'); gitIn(dir, 'commit', '-q', '-m', 'test: seed');
  fs.writeFileSync(path.join(dir, 'a.txt'), staged);
  gitIn(dir, 'add', 'a.txt');
  return dir;
}
// A made-up value, put together here so no secret-shaped text stands in this file.
const leaky = repo('leaky', 'id = AK' + 'IA' + 'Z'.repeat(16) + '\n'), clean = repo('clean', '2\n');

function decide(command, tool, hook, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [hook], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, SANAD_STATE_DIR: state, TEMP: root, TMP: root, TMPDIR: root } });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code !== 0) return reject(new Error(command.slice(0, 200) + ': ' + err));
      const h = out.trim() ? JSON.parse(out).hookSpecificOutput : {};
      resolve({ decision: h.permissionDecision || 'allow', reason: h.permissionDecisionReason || '' });
    });
    child.stdin.end(JSON.stringify({ session_id: 'r165-read2', cwd, tool_name: tool, hook_event_name: 'PreToolUse', tool_input: { command } }));
  });
}
// Every [command, tool] through each hook, four at a time; the message lists each one that got another answer.
async function every(commands, wanted, { on = [PUSH, COMMIT], cwd = clean, reason } = {}) {
  const wrong = [], list = commands.flatMap((c) => on.map((hook) => [...(Array.isArray(c) ? c : [c, 'Bash']), hook]));
  const next = async () => {
    for (let c = list.shift(); c; c = list.shift()) {
      const d = await decide(c[0], c[1], c[2], cwd);
      if (d.decision !== wanted || (reason && !reason.test(d.reason))) wrong.push(path.basename(c[2]) + ' ' + c[1] + ': ' + c[0] + '\n    -> ' + d.decision + ' ' + d.reason);
    }
  };
  await Promise.all([next(), next(), next(), next()]);
  assert.deepEqual(wrong, [], 'expected ' + wanted + ' for each');
}
const PS = 'PowerShell', P = 'git push origin main', C = 'git commit -m x';
const KEY = /AWS access key id/;

test('a quote in a comment hides no push from either guard', () => every([
  `# don't stop\n${P}`, `ls # it's here\n${P}`, `# say "hi\n${P}`, `# it's\n${P}\n# it's`, `ls; # don't\n${P}`, `(ls) # don't\n${P}`, `echo \${#x} a#b # it's\n${P}`, `ls # don't \\\n${P}`,
  `bash -c "# don't stop\n${P}"`, `echo $'it\\'s' # don't\n${P}`,
  [`# don't stop\n${P}`, PS], [`ls # it's here\n${P}`, PS], [`<# don't\nstop #>\n${P}`, PS], [`$a = 1 # it's\n${P}`, PS]], 'deny'));

test('a quote in a comment hides no commit from the scan', () => every([
  `# don't stop\n${C}`, `ls # it's here\n${C}`, `# say "hi\n${C}`, [`# don't stop\n${C}`, PS], [`<# don't #>\n${C}`, PS]], 'deny', { on: [COMMIT], cwd: leaky, reason: KEY }));

test('a push inside a PowerShell ( … ), $( … ), @( … ) or condition is refused by both guards', () => every([
  `if (${P}) { "ok" }`, `Write-Output (${P})`, `Write-Output "$(${P})"`, `$(${P})`, `$x = @(${P})`, `while (-not (${P})) { Start-Sleep 1 }`, `foreach ($l in (${P})) { $l }`,
  `Write-Output ((${P}) -join "x")`, `if ($a) { Write-Output (${P}) }`].map((c) => [c, PS]), 'deny'));

test('a push inside $( … ) or backticks is refused by both guards, also in double quotes', () => every([
  `echo "$(${P})"`, `echo $(${P})`, `echo "\`${P}\`"`, `echo \`${P}\``, `x=$(${P})`, `echo "$(echo "$(${P})")"`, `echo "\${x:-$(${P})}"`, `cat <(${P})`, `cat <<EOF\n$(${P})\nEOF`,
  `echo "$(case x in a) ${P};; esac)"`, `case x in a) ${P};; esac`, `echo "$((${P}) 2>&1)"`], 'deny'));

// The answer that this push is refused for the part before it, not only for the branch it names.
const BEFORE = /before it publishes/, F = 'git push origin feature';
test('a commit or a script inside a substitution counts as run before the push', () => every([
  `echo "$(${C})"; ${F}`, `x=$(npm run build) && ${F}`, `${F} "$(${C})"`, `# don't\n${C}\n${F}`, [`Write-Output (${C}); ${F}`, PS]], 'deny', { on: [PUSH], reason: BEFORE }));

test('control: a value read inside a substitution does not count as run before the push', async () => {
  const wrong = [];
  for (const [c, tool] of [[`b="$(git branch --show-current)"; ${F}`, 'Bash'], [`echo "on $(git rev-parse HEAD)"; ${F}`, 'Bash'], [`${F} && echo "$(npm run build)"`, 'Bash'], [`# don't\nb=$(git branch --show-current)\n${F}`, 'Bash'], [`Write-Output (Get-Date); ${F}`, PS]]) {
    const d = await decide(c, tool, PUSH, clean);
    if (BEFORE.test(d.reason)) wrong.push(c + ' -> ' + d.reason);
  }
  assert.deepEqual(wrong, []);
});

test('a commit inside a PowerShell ( … ) is scanned',() => every([
  `if (${C}) { "ok" }`, `Write-Output (${C})`, `$x = @(${C})`].map((c) => [c, PS]), 'deny', { on: [COMMIT], cwd: leaky, reason: KEY }));

test('a file added inside a substitution or below a comment is scanned with the commit after it', async () => {
  const dir = repo('added', '2\n');
  fs.writeFileSync(path.join(dir, 'key.txt'), 'id = AK' + 'IA' + 'Z'.repeat(16) + '\n');
  await every([`x=$(git add key.txt); ${C}`, `echo "$(git add key.txt)" && ${C}`, `${C} -m "$(git add key.txt)"`, `# don't\ngit add key.txt\n${C}`, [`Write-Output (git add key.txt); ${C}`, PS]], 'deny', { on: [COMMIT], cwd: dir, reason: KEY });
  await every([`x=$(git status); ${C}`], 'allow', { on: [COMMIT], cwd: dir });
  await every([`# don't\ngit add a.txt\n${C}`, `echo "$(git add a.txt)"; ${C}`], 'allow', { on: [COMMIT] });
});

test('after source, eval or Invoke-Expression that may have changed the folder, a commit asks and a push is refused', async () => {
  const moves = ['source ./env.sh; ', '. ./env.sh && ', 'eval "cd ../leaky"; ', 'eval "$(cat x)"; ', ['Invoke-Expression "cd ../leaky"; ', PS], ['iex $x; ', PS], ['. ./env.ps1; ', PS]];
  const then = (what) => moves.map((m) => (Array.isArray(m) ? [m[0] + what, m[1]] : m + what));
  // 2026-12-22 (third review of 1.6.5): the two that name the folder ../leaky were asked too. Each folder the command may
  // stand in is scanned first now, and the key staged there refuses them.
  const named = (c) => String(c).includes('../leaky');
  await every(then(C).filter((c) => !named(c)), 'ask', { on: [COMMIT] });
  await every(then(C).filter(named), 'deny', { on: [COMMIT], reason: KEY });
  await every(then(P), 'deny');
  await every(then(C), 'deny', { on: [COMMIT], cwd: leaky, reason: KEY });      // what this folder holds is still scanned
});

test('control: comments, printed words, messages and heredoc bodies that only talk about it pass both guards', () => every([
  `# don't stop\nls`, `# then ${P}\nls`, `ls # don't ${P}`, `echo "${P}" # it's only text`, `echo '${P}' # don't`, 'git commit -m "docs: don\'t push to main"', `git commit -m "docs: why # and $x" # it's done`,
  `git commit -m "$(cat <<'EOF'\nfix: it's (a) "thing"; \`x\` # no\n\n${P} was hidden: $(${P})\nEOF\n)"`, `cat > n.txt <<'EOF'\n# don't\n${P}\nEOF`, 'echo ${#x} ${x#y} $# a#b $((1<<x)) $((2#11))',
  'echo "$(git status)" # it\'s clean', 'x=$(git rev-parse HEAD); echo "$x"', 'eval "ls"; git commit -m x', 'case "$1" in a) git status;; esac', "echo it\\'s fine",
  [`# don't stop\nls`, PS], [`<# ${P}\nit's #>\nls`, PS], [`Write-Output "${P}" # it's text`, PS], ['if (git status) { "ok" }', PS], ['(Get-Date).Year; git log -1', PS],
  [`$m = "${P}"; if ($m) { Write-Output $m }`, PS], ["$a = @('log','-1'); git @a", PS], [`git commit -m @'\nfix: (a) # b\n\n${P}\n'@`, PS]], 'allow'));

// (The commit guard refuses these three since before 1.6.5: it asks for a push in a command of its own.)
test('control: a substitution that is only text does not reach the push guard', () => every([
  `cat > n.txt <<'EOF'\n# don't\n$(${P})\n\`${P}\`\nEOF`, `echo "\\$(${P})"`, [`Write-Output '$(${P})'`, PS]], 'allow', { on: [PUSH] }));

test('control: only the guards ask for the new reading; every other reader gets the records it always got', () => {
  const { parseCommand, splitSegments } = createRequire(import.meta.url)(path.join(hooks, 'lib', 'shell-command.cjs'));
  for (const guard of [false, true]) {
    const texts = (c, tool) => parseCommand(c, { cwd: clean, tool, guard }).map((r) => r.text);
    assert.deepEqual(texts(`# don't stop\n${P}`, 'Bash'), [`# don't stop\n${P}`]);
    assert.deepEqual(texts(`echo "$(${P})"`, 'Bash'), [`echo "$(${P})"`]);
    assert.deepEqual(texts(`Write-Output (${P})`, PS), [`Write-Output (${P}`]);
  }
  assert.deepEqual(splitSegments(`# don't stop\n${P}`, 'Bash'), [`# don't stop\n${P}`]);
});

test('a command of 100,000 characters is judged long before the hooks\' own limit', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  const long = (s) => s.repeat(Math.ceil(100000 / s.length));
  for (const [name, command, tool] of [['comments', long("# don't\nls\n") + P, 'Bash'], ['substitutions', long('echo "$(a)"; ') + "# don't\n" + P, 'Bash'], ['nested', `# don't\n${P}\n` + long('$('), 'Bash'], ['parentheses', `if (${P}) { 1 }\n` + long('('), PS]]) {
    for (const hook of [PUSH, COMMIT]) {
      const start = Date.now(), d = await decide(command, tool, hook, clean), took = Date.now() - start;
      assert.equal(d.decision, 'deny', name + ' ' + path.basename(hook));
      assert.ok(took < 10000, `${name}: took ${took} ms`);
    }
  }
});
