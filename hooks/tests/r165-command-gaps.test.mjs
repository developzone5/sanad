// 2026-12-22 (owner, 1.6.5): "Command guard gaps in policy-guard.js": pushes that no check saw, programs stopped by name,
// and three destructive commands that did not ask. The real hooks get synthetic PreToolUse input on temporary
// repositories; no command under test is ever run.
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'r165-command-gaps-'));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 }); } catch { /* temp dir */ } });
const state = path.join(root, 'state'), fakeTemp = path.join(root, 'faketemp');
fs.mkdirSync(state); fs.mkdirSync(fakeTemp);
const gitIn = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

// The commit guard with a five-minute scan budget, so a busy machine cannot turn its answer (as guard-gaps.test.mjs does).
const copy = path.join(root, 'hooks');
fs.cpSync(path.join(hooks, 'lib'), path.join(copy, 'lib'), { recursive: true });
fs.writeFileSync(path.join(copy, 'precommit-guard.js'),
  fs.readFileSync(path.join(hooks, 'precommit-guard.js'), 'utf8').replace(/^const DEADLINE_MS = \d+;/m, 'const DEADLINE_MS = 300000;'));

function repo(name) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  gitIn(dir, 'init', '-q', '-b', 'feature');
  gitIn(dir, 'config', 'user.name', 'walk');
  gitIn(dir, 'config', 'user.email', 'walk@example.com');
  gitIn(dir, 'config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(dir, 'app.js'), 'module.exports = 1;\n');
  gitIn(dir, 'add', 'app.js'); gitIn(dir, 'commit', '-q', '-m', 'test: seed');
  gitIn(root, 'init', '-q', '--bare', name + '.git');
  gitIn(dir, 'remote', 'add', 'origin', path.join(root, name + '.git'));
  gitIn(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/staging');
  // Code that is not on the remote yet, so a push has something to prove.
  fs.writeFileSync(path.join(dir, 'app.js'), 'module.exports = 2;\n');
  gitIn(dir, 'add', 'app.js'); gitIn(dir, 'commit', '-q', '-m', 'test: change the code');
  return dir;
}
const work = repo('work');

function decide(command, { tool = 'Bash', cwd = work, hook = path.join(hooks, 'policy-guard.js'), session = 'r165-gaps' } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [hook], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, SANAD_STATE_DIR: state, TEMP: fakeTemp, TMP: fakeTemp, TMPDIR: fakeTemp } });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code !== 0) return reject(new Error(command + ': ' + err));
      const h = out.trim() ? JSON.parse(out).hookSpecificOutput : {};
      resolve({ decision: h.permissionDecision || 'allow', reason: h.permissionDecisionReason || '' });
    });
    child.stdin.end(JSON.stringify({ session_id: session, cwd, tool_name: tool, hook_event_name: 'PreToolUse', tool_input: { command } }));
  });
}
// Every command of one kind, four hooks at a time; the message lists each one that got another answer.
async function every(commands, decision, reason, opts = {}) {
  const wrong = [], list = commands.map((c) => (Array.isArray(c) ? c : [c, opts.tool || 'Bash']));
  const next = async () => {
    for (let c = list.shift(); c; c = list.shift()) {
      const d = await decide(c[0], { ...opts, tool: c[1] });
      if (d.decision !== decision || (reason && !reason.test(d.reason))) wrong.push(c.join('   <- ') + '\n    -> ' + d.decision + ' ' + d.reason);
    }
  };
  await Promise.all([next(), next(), next(), next()]);
  assert.deepEqual(wrong, [], 'expected ' + decision + ' for each');
}
const PS = 'PowerShell';
const PROTECTED = /targets `main`/;
// A push behind another program is refused as one behind `bash -c` is: it must be its own command.
const AS_PUSH = /targets `main`|before it publishes|push cannot be checked/;

// ---- 1. hidden pushes ------------------------------------------------------------------------------------------------

test('[J1] git send-pack and git subtree push get the same answer as the git push they are', async () => {
  for (const [hidden, plain] of [
    ['git send-pack origin HEAD:feature', 'git push origin HEAD:feature'],
    ['git subtree push --prefix=lib origin feature', 'git push origin HEAD:refs/heads/feature'],
    ['git subtree --prefix lib push origin +HEAD:feature', 'git push origin +HEAD:refs/heads/feature']]) {
    const a = await decide(hidden), b = await decide(plain);
    assert.equal(b.decision, 'deny', 'the plain push has no evidence: ' + plain);
    assert.deepEqual(a, b, hidden);
  }
  await every(['git send-pack origin HEAD:main', 'git send-pack --force origin HEAD:refs/heads/main', 'git subtree push -P lib origin main',
    'git subtree push --prefix=lib origin HEAD:main', 'git -c alias.sp=send-pack sp origin HEAD:main'], 'deny', PROTECTED);
});

test('[J1] a send-pack or subtree push that does not name what it sends is refused', () => every([
  'git send-pack origin', 'git send-pack --all origin', 'git send-pack --stdin origin < refs.txt', 'git subtree push --prefix=lib origin',
  'git http-push https://example.invalid/r.git HEAD:feature'], 'deny'));

test('[J1] find -exec, Start-Process and other hand-offs of a push are refused like a push', () => every([
  'find . -maxdepth 0 -exec git push origin HEAD:main \\;', "find . -name x -print -execdir git push origin HEAD:main ';'",
  'find . -type f -exec git add {} + -exec git push origin HEAD:main \\;', "find . -maxdepth 0 -exec sh -c 'git push origin HEAD:main' \\;",
  'find . -exec git add {} \\; -exec git push origin HEAD:main \\;',
  ["Start-Process git -ArgumentList 'push','origin','HEAD:main' -Wait -NoNewWindow", PS], ['Start-Process -FilePath "git.exe" -ArgumentList "push origin HEAD:main"', PS],
  ["Start-Process -ArgumentList @('push', 'origin', 'HEAD:main') -FilePath git", PS], ["saps git 'push origin HEAD:main'", PS],
  ["Start-Process powershell -ArgumentList '-NoProfile','-Command','git push origin HEAD:main'", PS], ['cmd /c start "" /wait git push origin HEAD:main', PS],
  'cmd //c "git push origin HEAD:main"', ['1..2 | ForEach-Object { git push origin HEAD:main }', PS], ['Start-Job { git push origin HEAD:main }', PS],
  'go() { git push origin HEAD:main; }; go', "git submodule foreach 'git push origin HEAD:main'", "git rebase --exec 'git push origin HEAD:main' HEAD~1",
  'echo push origin HEAD:main | xargs git'], 'deny', AS_PUSH));

test('[J1] a subcommand held in a variable that the same command sets is read: push is judged as a push', () => every([
  'S=push; git $S origin HEAD:main', 'export S=push && git "${S}" origin HEAD:main', 'S="push origin"; git $S HEAD:main', "S=pu'sh'; git $S origin HEAD:main",
  'A=pu; B=sh; git $A$B origin HEAD:main', 'O=--no-pager; S=push; git -C . $O $S origin HEAD:main', 'for s in status push; do git $s origin HEAD:main; done',
  'args=(push origin HEAD:main); git "${args[@]}"', 'G=git; $G push origin HEAD:main', "bash -c 'S=push; git $S origin HEAD:main'", 'S=push; bash -c "git $S origin HEAD:main"',
  'git >out.txt push origin HEAD:main', ["$s = 'push'; git $s origin HEAD:main", PS], ["$a = @('push','origin','HEAD:main'); git @a", PS],
  ["foreach ($s in 'status','push') { git $s origin HEAD:main }", PS], ["$g = 'C:\\Program Files\\Git\\cmd\\git.exe'; & $g push origin HEAD:main", PS]], 'deny', AS_PUSH));

test('[J1] a git subcommand nobody can read is refused, since it may be a push', () => every([
  'git $CMD origin HEAD:main', 'git $(cat cmd.txt)', 'git `cat cmd.txt`', 'read s < cmd.txt; git $s origin', 'S=status; printf -v S %s "$X"; git $S', 'cat cmd.txt | xargs git',
  'git pu\\sh origin HEAD:main', 'g() { git "$@"; }; g push origin main', ['git pu`sh origin HEAD:main', PS], ['git $env:VERB origin', PS]], 'deny', /cannot be read/));

test('[J1] a push to a branch named by a variable is refused: it could be a protected one', () => every(
  ['B=main; git push origin HEAD:$B', 'git push origin "HEAD:refs/heads/$(cat b.txt)"'], 'deny', /a variable or a substitution/));

test('[J1] the secret scan reads the hidden forms too', async () => {
  const leaky = repo('leaky');
  fs.writeFileSync(path.join(leaky, '.env'), 'FIXTURE_ONLY=not-a-credential\n');
  gitIn(leaky, 'add', '.env'); gitIn(leaky, 'commit', '-q', '-m', 'test: add env');
  await every(['git send-pack origin HEAD:feature', 'git subtree push --prefix=lib origin feature', 'S="push origin"; git $S HEAD:feature',
    'find . -maxdepth 0 -exec git push origin HEAD:feature \\;'], 'deny', /credential file/, { cwd: leaky, hook: path.join(copy, 'precommit-guard.js') });
});

test('[J1] a hidden push stays refused while the owner has turned Sanad off', async () => {
  const session = 'r165-gaps-off';
  const r = spawnSync(process.execPath, [path.join(hooks, 'sanad-switch.js')], { encoding: 'utf8', windowsHide: true, env: { ...process.env, SANAD_STATE_DIR: state },
    input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: session, cwd: work, prompt: 'do not use Sanad' }) });
  assert.match(r.stdout, /Sanad is off/);
  await every(['git reset --hard HEAD~1'], 'allow', null, { session });
  await every(['git send-pack origin HEAD:main', 'S=push; git $S origin HEAD:main', 'git $CMD origin HEAD:main'], 'deny', null, { session });
});

test('[J1] control: ordinary commands of the same shapes are not refused', () => every([
  'cmd=status; git $cmd', 'cmd="log --oneline"; echo "cmd is $cmd"; git $cmd -3', 'for c in "status -s" "log -1"; do git $c; done', 'args=(log --oneline -1); git "${args[@]}"',
  'R=.; git -C "$R" status', 'g() { git -C . "$@"; }; g status; g log -1', 'O=--no-pager; git $O log -1', 'git 2>/dev/null status', 'git log --oneline $RANGE',
  'git send-pack --dry-run origin HEAD:feature', 'git push --dry-run origin HEAD:feature', 'git subtree split --prefix=lib', 'git subtree pull --prefix=lib origin staging',
  'find . -name "*.js" -exec git log -1 -- {} \\;', 'find . -name "*.js" -exec grep -n push {} +', 'echo "git send-pack origin HEAD:main"', 'grep -rn "find . -exec git push" docs',
  'git commit -m "docs: say why git send-pack and git $CMD are refused"', "cat > notes.txt <<'EOF'\ngit send-pack origin HEAD:main\ngit $CMD\nEOF",
  'git ls-files | xargs git log -1 --', "git submodule foreach 'git status'",
  ["$a = @('log','-1'); git @a", PS], ["$c = 'status'; git $c", PS], ["Start-Process git -ArgumentList 'status' -Wait", PS], ['Start-Process https://example.invalid/push', PS],
  ['1..2 | % { git log -1 }', PS]], 'allow'));

// ---- 2. stopping programs by name ------------------------------------------------------------------------------------

const BY_NAME = /stops programs by name/;

test('[J2] taskkill, pkill and killall with the name node, codex or claude ask', () => every([
  ['taskkill /IM node.exe', PS], ['taskkill /F /IM node.exe /T', PS], ['taskkill /f /im "codex.exe"', PS], ['taskkill /IM claude*', PS], ['taskkill /F /FI "IMAGENAME eq node.exe"', PS],
  'taskkill //F //IM node.exe', 'cmd //c "taskkill //IM node.exe"', 'cmd /c "taskkill /F /IM claude.exe"', ["Start-Process taskkill -ArgumentList '/F','/IM','node.exe'", PS],
  'pkill node', 'pkill -9 node', 'pkill -f codex', 'pkill -f "node server.js"', 'pkill -u me -x claude', 'sudo pkill -KILL node', 'pkill nod', 'N=node; pkill $N', 'pkill "$NAME"',
  'killall node', 'killall -9 codex', "killall -r 'cla.*'", 'sleep 1; killall claude || true', "bash -c 'pkill node'", 'ssh box "pkill node"'], 'ask', BY_NAME));

test('[J2] Stop-Process by name, and every plain PowerShell form of it, asks', () => every([
  'Stop-Process -Name node', 'Stop-Process -Name node -Force', 'Stop-Process -ProcessName codex', 'Stop-Process -Name vite, claude', "Stop-Process -Name 'node*'", 'Stop-Process -Name *',
  'spps -n node', 'kill -Name node', 'Get-Process node | Stop-Process', 'Get-Process -Name node,vite -ErrorAction SilentlyContinue | Stop-Process -Force', 'gps codex | kill',
  "Get-Process | Where-Object { $_.ProcessName -eq 'node' } | Stop-Process -Force", 'Stop-Process -Id (Get-Process node).Id', '$p = Get-Process node; Stop-Process -Id $p.Id',
  'Get-Process node | ForEach-Object { Stop-Process -Id $_.Id }', 'Get-Process claude | % { $_.Kill() }', '(Get-Process node).Kill()', 'foreach ($p in Get-Process node) { Stop-Process $p }',
  "$n = 'node'; Stop-Process -Name $n", 'wmic process where name="node.exe" delete', "wmic process where \"name='claude.exe'\" call terminate",
  "Get-CimInstance Win32_Process -Filter \"name='node.exe'\" | Invoke-CimMethod -MethodName Terminate"], 'ask', BY_NAME, { tool: PS }));

test('[J2] a kill that gets its ids from a list of node, codex or claude programs asks', () => every([
  'kill $(pgrep node)', 'kill -9 `pgrep -f codex`', 'kill $(pidof node)', 'pgrep node | xargs kill -9', "ps aux | grep '[n]ode server' | awk '{print $2}' | xargs kill",
  "kill -9 $(ps aux | grep node | grep -v grep | awk '{print $2}')", 'P=$(pgrep -f claude); kill $P', 'for p in $(pgrep node); do kill "$p"; done', 'pgrep node | while read p; do kill $p; done',
  'taskkill //F //PID $(pgrep node)'], 'ask', BY_NAME));

test('[J2] control: a stop by process id, or of another program, answers as before', () => every([
  'kill 1234', 'kill -9 1234 5678', 'kill %1', 'kill 1234 # the old node server', 'node server.js & PID=$!; sleep 1; kill $PID; ps aux | grep node', 'kill $(cat server.pid)', 'lsof -ti:3000 | xargs kill',
  'ps aux | grep node', 'pgrep -f node; kill 1234', 'pkill -f vite', 'pkill -P 1234', 'pkill -0 node', 'killall nginx', "pkill -f 'dotnet run'", 'taskkill //PID 1234 //T //F', 'docker stop node',
  ['taskkill /PID 1234 /T /F', PS], ['taskkill /IM dotnet.exe /F', PS], ['Stop-Process -Id 1234 -Force', PS], ['Stop-Process 1234', PS], ['Stop-Process -Name dotnet', PS], ['Get-Process node', PS],
  ['Get-Process vite | Stop-Process', PS], ["$p = Start-Process notepad -PassThru; Stop-Process -Id $p.Id", PS], ['wmic process where name="node.exe" get processid', PS]], 'allow'));

test('[J2] control: text that only names these commands does not ask', () => every([
  'echo "taskkill /IM node.exe"', 'grep -rn "pkill node" docs', 'git commit -m "fix: never run pkill node or killall claude"', "cat > stop.txt <<'EOF'\npkill node\nStop-Process -Name node\ndropdb app\nEOF",
  "git log --grep='Stop-Process -Name node'", ['Write-Output "Get-Process node | Stop-Process"', PS], ["Select-String -Pattern 'taskkill /IM node.exe' README.md", PS]], 'allow'));

// ---- 3. three more destructive commands ------------------------------------------------------------------------------

test('[J3] dropdb, kubectl delete and terraform destroy ask', async () => {
  await every(['dropdb app', 'dropdb -h localhost --if-exists app', 'sudo -u postgres dropdb app', 'docker exec db dropdb app', 'kubectl exec db-0 -- dropdb app'], 'ask', /dropdb/);
  await every(['kubectl delete pod web', 'kubectl -n prod delete deployment web', 'kubectl --context=prod --namespace x delete -f k8s/', 'kubectl delete ns x --dry-run=none',
    'kubectl get pods -o name | xargs kubectl delete', ['kubectl.exe delete pod web', PS], 'ssh box "kubectl delete pod web"'], 'ask', /kubectl delete/);
  await every(['terraform destroy', 'terraform -chdir=infra destroy -auto-approve', 'terraform apply -destroy', ['terraform.exe destroy', PS]], 'ask', /terraform/);
});

test('[J3] control: a dry run, a plan and other verbs answer as before', () => every([
  'kubectl delete pod web --dry-run=client', 'kubectl delete -f k8s/ --dry-run=server -o yaml', 'kubectl get pods', 'kubectl auth can-i delete pods', 'kubectl -n delete get pods', 'kubectl logs web',
  'terraform plan -destroy', 'terraform plan', 'terraform apply plan.out', 'terraform state list', 'createdb app', 'echo "dropdb app"', 'grep -rn "terraform destroy" docs'], 'allow'));
