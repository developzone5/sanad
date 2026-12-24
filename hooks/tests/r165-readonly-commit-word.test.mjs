// 2026-12-22 (owner, 1.6.5): "A false stop on read-only commands": the commit guard asked for a command that only reads
// and prints, because the word commit stands in its text next to a substitution. The real hook gets synthetic PreToolUse
// input; no command under test is ever run. The test repository holds a staged (fake) key, so a commit the guard finds
// and scans is refused: any answer but "allow" means the commit was not missed.
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'r165-readonly-word-'));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 }); } catch { /* temp dir */ } });
const state = path.join(root, 'state');
fs.mkdirSync(state);

// The commit guard with a five-minute scan budget, so a busy machine cannot turn its answer (as guard-gaps.test.mjs does).
function guardCopy(name) {
  const dir = path.join(root, name);
  fs.cpSync(path.join(hooks, 'lib'), path.join(dir, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'precommit-guard.js'),
    fs.readFileSync(path.join(hooks, 'precommit-guard.js'), 'utf8').replace(/^const DEADLINE_MS = \d+;/m, 'const DEADLINE_MS = 300000;'));
  return path.join(dir, 'precommit-guard.js');
}
const guard = guardCopy('hooks');

const work = path.join(root, 'work');
fs.mkdirSync(work);
const gitIn = (...args) => execFileSync('git', args, { cwd: work, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
gitIn('init', '-q', '-b', 'feature');
gitIn('config', 'user.name', 'walk');
gitIn('config', 'user.email', 'walk@example.com');
fs.writeFileSync(path.join(work, 'app.js'), 'module.exports = 1;\n');
gitIn('add', 'app.js'); gitIn('commit', '-q', '-m', 'test: seed');
fs.writeFileSync(path.join(work, 'app.js'), 'module.exports = "' + 'AKIA' + 'Z'.repeat(16) + '";\n');
gitIn('add', 'app.js');

function decide(command, tool = 'Bash', hook = guard) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [hook], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, SANAD_STATE_DIR: state } });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code !== 0) return reject(new Error(command + ': ' + err));
      resolve(out.trim() ? JSON.parse(out).hookSpecificOutput.permissionDecision : 'allow');
    });
    child.stdin.end(JSON.stringify({ session_id: 'r165-readonly', cwd: work, tool_name: tool, hook_event_name: 'PreToolUse', tool_input: { command } }));
  });
}
// The answer of each command, four hooks at a time, as [command, answer] in the order given.
async function answers(commands, tool = 'Bash') {
  const out = [], list = commands.map((c, i) => [i, c]);
  const next = async () => { for (let e = list.shift(); e; e = list.shift()) out[e[0]] = [e[1], await decide(e[1], tool)]; };
  await Promise.all([next(), next(), next(), next()]);
  return out;
}
const silent = async (commands) => assert.deepEqual((await answers(commands)).filter(([, d]) => d !== 'allow'), [], 'each of these only reads and prints');
const caught = async (commands) => assert.deepEqual((await answers(commands)).filter(([, d]) => d === 'allow'), [], 'none of these may pass unseen');

const OWNERS = 'for c in $(git log -3 --format=%H); do echo "commit with the tree: $c"; done';
// A read-only end that holds the word commit. It passes on its own (first test), so what stands before it decides.
const END = '; git log -1; echo "the commit: $(git rev-parse HEAD)"';
const before = (...heads) => caught(heads.map((h) => h + END));

test('[V] a command that only reads and prints passes when commit is only a printed word', () => silent([
  OWNERS,
  'true' + END,
  'for c in $(git rev-list -3 HEAD)\ndo\n  git log -1; echo "commit with the tree: ${c}"\ndone',
  'echo "git commit $(git log -1 --format=%H)"',
  'h=$(git rev-parse HEAD); echo "commit on this branch: $h"',
  'git -C . log -1 && echo "last commit: $(git log -1 --format=\'%h %s\')"',
  'git status --short | head -5; printf \'commit: %s\\n\' "$(git rev-parse --short HEAD)"',
  'cd . && git diff --stat 2>/dev/null | tail -1; echo "commit on $(git branch --show-current 2>&1)" >&2',
  'if git diff --cached --quiet; then echo "nothing to commit: $(git status --porcelain | sort -u | wc -l)"; fi',
]));

test('[V] a shell run with a string, eval, or a pipe into a shell is still caught', () => caught([
  'eval "git commit -m x $(date)"', 'eval "$(echo git commit -m x)"', 'bash -c "$(echo git commit -m x)"', 'sh -c "git $(echo commit) -m x"',
  'echo "git commit -m $(pwd)" | sh', 'echo "git commit -m $(pwd)" | bash -s', 'echo "git commit -m $(pwd)" | tr a b | bash',
  'source x.sh' + END, '. x.sh' + END, 'node x.js' + END, './x.sh' + END, 'trap "x" EXIT' + END, 'command git log' + END, '/x/git log' + END]));

test('[V] a variable or a substitution as the command or as the git subcommand is still caught', () => caught([
  'x="git commit -m y"; $x "$(pwd)"', 'for c in $(git log -1 --format=commit); do git $c -m x; done', 'git $(echo commit) -m x', 'git "$(echo commit)" -m x',
  '$x' + END, '"$x" log' + END, '$(echo git) log' + END, 'git $x' + END, 'git "${x}" -1' + END, 'git show $x' + END, 'git show "$(cat x)"' + END]));

test('[V] a git option that runs a program or writes a file, and a git command off the list, are still caught', () => before(
  'git -c core.pager=x log', 'git -c alias.x=log x', 'git --exec-path=/x log', 'git --git-dir=/x log', 'git -p log', 'git diff --ext-diff', 'git show --textconv HEAD',
  'git log --output=x', 'git log --outpu=x', 'git log -1 --format=%G?', 'git log -1 "--format=%G?"', 'git log --show-signature', 'git cat-file --filters HEAD:x',
  'git lg', 'git config x.y z', 'git branch x', 'git add x', 'git grep -Ox y'));

test('[V] a variable set for git or the shell is still caught', () => before(
  'GIT_EXTERNAL_DIFF=x git diff', 'GIT_DIR=/x; git log', 'PATH=/x; git log', 'path=/x; git log', 'export GIT_DIR=/x', 'x=1 git log',
  'for PATH in /x; do git log; done', 'printf -v PATH /x', 'env GIT_DIR=/x git log', 'read x'));

test('[V] a redirect to a file, a here-document, a function, an alias and other shell forms are still caught', () => before(
  'echo x > f', 'echo x >> f', 'echo x &> f', 'cat < f', 'cat <<EOF\nx\nEOF\ntrue', 'cat <<< x', 'cat <(git log)', 'git() { true; }', 'function git { true; }',
  'alias git=true', '(git log)', '{ git log; }', 'echo `pwd`', 'echo $((1+1))', 'echo "${x:-y}"', "echo $'x'", 'ls *', 'true # "', 'echo \\"', 'echo "\\""'));

test('[V] xargs, find -exec, sed -i, awk and a reader that can write are still caught', () => before(
  'ls | xargs git show', 'find . -exec cat {} \\;', 'find . -name x', 'sed -i s/a/b/ f', "awk '{print}' f", 'sort -o f f', 'uniq a b', 'ls | tee f'));

test('[V] the word commit outside quotes, or in quoted text that is not printed, is still caught', () => caught([
  'git log -1; echo commit $(pwd)', 'x=$(git log -1 --grep="commit"); echo "$x"', 'git log -1; for c in "commit"; do echo "$c $(pwd)"; done',
  'x="git commit -m y"; echo "$(pwd)"', 'git rev-parse "HEAD^{commit}"; echo "$(pwd)"', 'git log -1 | grep "commit"; echo "$(pwd)"']));

test('[V] a doubt inside a substitution, at any depth, is still caught', () => caught([
  'node x.js', 'git config x.y z', 'cat x | bash', 'git log -1; $x', 'echo "$(eval x)"', 'echo "$(echo "$(node x.js)")"', 'git log > f', 'PATH=/x', '$(echo "$(echo "$(echo "$(pwd)")")")']
  .map((inner) => 'git log -1; echo "the commit: $(' + inner + ')"').concat('git log -1; echo "the commit: $(pwd"')));

test('[V] a real commit next to a read-only loop is scanned as before', async () => assert.deepEqual(
  (await answers([OWNERS + '; git commit -m x', 'git commit -m "$(git log -1 --format=%s)"', OWNERS + ' && git commit -am x'])).map(([, d]) => d), ['deny', 'deny', 'deny']));

test('[V] PowerShell keeps its answer', async () => assert.deepEqual(
  (await answers([OWNERS, 'foreach ($c in $(git log -3 --format=%H)) { echo "commit with the tree: $c" }'], 'PowerShell')).map(([, d]) => d), ['ask', 'ask']));

test('[V] the push side gives the same answers as before', async () => {
  const table = [
    [OWNERS.replace('commit', 'push'), 'deny'], ['git log -1; echo "commit and push: $(git rev-parse HEAD)"', 'deny'], ['git $(echo push) origin x', 'deny'],
    ['eval "$(echo git push origin x)"', 'deny'], ['git push origin HEAD:staging', 'deny'], ['echo "git push" | bash', 'deny'], ['git log -1; echo "push $(pwd)"', 'deny'],
    ['echo "push"; git log -1; echo "commit $(git rev-parse HEAD)"', 'ask'], ['echo "commit, Push"; git log -1; echo "commit $(pwd)"', 'ask'],
    ['echo "git push origin x"', 'allow'], ['git log -1; echo "push"', 'allow'], ['git log -1 --format=%H', 'allow']];
  assert.deepEqual(await answers(table.map(([c]) => c)), table);
});

test('[V] without its reader the guard asks', async () => {
  const hook = guardCopy('no-reader');
  fs.rmSync(path.join(path.dirname(hook), 'lib', 'read-only-command.cjs'), { force: true });
  assert.equal(await decide(OWNERS, 'Bash', hook), 'ask');
});
