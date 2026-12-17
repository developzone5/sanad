// 2026-12-17 (owner, round 4): "close the refused-bot route to the second PC by refusing every remote tool in a refused bot
// session". Before, hooks/second-pc-guard.js refused a remote tool only when the command named the saved host, so a
// refused bot session still reached the second PC by its address (`ssh 10.0.0.5`), by a substitution
// (`ssh $(git config --get sanad.remoteHost) ls`), by git (`git ls-remote pc2:repo.git`) or by PowerShell's short name
// (`icm -ComputerName pc2`). These tests pin the rule: in a bot session that second-pc.mjs botAsk refuses, every remote
// tool is refused whatever host it names (a $variable or a command substitution as the target counts as remote); local
// work and git to a remote by its name (origin) stay allowed; a normal session and a bot session the owner's setting
// allows are unchanged, and a normal session pays no file read and no child process for it.
// Everything runs in temp folders (state, Claude settings, repositories); no ssh runs: the hook only decides.
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { askSecondPc } from '../../skills/gate/tests/second-pc-fixture.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..', '..');
const req = createRequire(import.meta.url);
const guardLib = req(path.join(ROOT, 'hooks', 'second-pc-guard.js'));
const switchHook = req(path.join(ROOT, 'hooks', 'sanad-switch.js'));
const guardFile = path.join(ROOT, 'hooks', 'second-pc-guard.js');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v16-second-pc-routes-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
const claude = path.join(root, 'claude'), none = path.join(root, 'none.gitconfig');
fs.mkdirSync(claude, { recursive: true });
fs.writeFileSync(none, '[user]\n\tname = Fixture\n\temail = fixture@example.invalid\n');
const clean = { ...process.env, CLAUDE_CONFIG_DIR: claude, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: none };
for (const k of Object.keys(clean)) if (/^(ORCA_BOT_TOOLS_TOKEN|ORCA_AGENT_SESSION_ID|ORCA_TERMINAL_HANDLE|ORCA_USER_DATA_PATH|SANAD_STATE_DIR|SANAD_PROJECTS_DIR)$/i.test(k)) delete clean[k];
const BOT = { ORCA_BOT_TOOLS_TOKEN: 'bot-run-key' };
const P = 'pu' + 'sh';   // git's publishing word, kept out of this file's own command lines

let n = 0;
/** A work folder: a repository (with the second PC saved unless `host` is ''), a task, its own state folder. `said`: the
 *  owner's whole typed message, given to the real switch hook first. */
function work({ said, host = 'pc2' } = {}) {
  const dir = path.join(root, 'case-' + (++n));
  const repo = path.join(dir, 'repo'), state = path.join(dir, 'state'), notes = path.join(dir, 'notes');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  const env = { ...clean, SANAD_STATE_DIR: state, SANAD_PROJECTS_DIR: path.join(dir, 'projects') };
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q');
  // 2026-12-17 (114-1): git by a plain name passes in a refused bot session only to a saved remote, as `origin` is here.
  git('remote', 'add', 'origin', 'https://example.invalid/r.git');
  if (host) { git('config', 'sanad.remoteHost', host); git('config', 'sanad.remoteRepo', 'C:/r/App'); }
  process.env.SANAD_STATE_DIR = state;
  askSecondPc(repo, { state, notes, asked: false });
  if (said) switchHook.answer({ hook_event_name: 'UserPromptSubmit', prompt: said, session_id: 'owner-session', cwd: repo }, env);
  return { dir, repo, state, notes, env };
}
/** The hook as Claude Code runs it: the event on stdin, its decision on stdout. */
function guard(w, env, command, tool_name = 'Bash') {
  const r = spawnSync(process.execPath, [guardFile], {
    input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's1', tool_name, tool_input: { command }, cwd: w.repo }),
    encoding: 'utf8', windowsHide: true, env, timeout: 60000,
  });
  assert.equal(r.status, 0, r.stderr);
  const out = r.stdout.trim() ? JSON.parse(r.stdout) : {};
  const h = out.hookSpecificOutput || {};
  return { decision: h.permissionDecision || 'allow', reason: h.permissionDecisionReason || '' };
}
/** decide() with botAsk answering "refused" for a bot session, and a count of how often it was asked. */
const refusedAsk = () => { const f = () => { f.calls++; return { allowed: false, why: 'that setting is off here' }; }; f.calls = 0; return f; };

// The routes that reached the second PC from a refused bot session before (the round-4 probes), and the rest of the rule.
const PROBES = ['ssh 10.0.0.5', 'ssh $(git config --get sanad.remoteHost) ls', 'git ls-remote pc2:repo.git', 'icm -ComputerName pc2'];
const REMOTE = [
  ...PROBES,
  'ssh git@github.com', 'scp ./a.zip 10.0.0.5:C:/r/', 'sftp backup', 'ssh-copy-id me@10.0.0.5', 'plink -batch box ls', 'pscp a box:/x',
  'C:/Windows/System32/OpenSSH/ssh.exe box', '& "C:\\Windows\\System32\\OpenSSH\\ssh.exe" box', 's\\sh box', 'xargs -I {} ssh {} < hosts',
  'bash -c "cd x && ssh box ls"', 'sh -c "sudo ssh box"', `node -e "require('child_process').exec('ssh box')"`,
  'rsync -a ./ box:/r/App/', 'rsync -avze ssh ./ ./out', 'rsync -a --rsh=plink ./ ./out', 'rsync -a ./ rsync://box/mod', 'rsync -a ./ $DEST',
  `git ${P} ssh://box/r.git main`, `git ${P} git@box:r.git main`, 'git clone box:r.git', 'git fetch -t box:r', `git ${P} $REMOTE main`,
  'git clone $(cat url.txt)', 'git clone `cat url.txt`', 'git remote add pc box:r.git', 'git remote set-url origin me@box:r.git',
  'git config remote.pc.url box:r.git', 'git -c core.sshCommand=plink fetch origin', 'git -c remote.x.url=box:r fetch x',
  'git archive --remote=box:r HEAD', 'git submodule add box:r lib', 'bash -c "git ls-remote box:r"', 'git fetch ext::sh',
  'Invoke-Command -ComputerName box -ScriptBlock { ls }', 'Enter-PSSession box', 'etsn -HostName box', 'New-PSSession -ComputerName box',
  'nsn box', 'Copy-Item a.zip -ToSession $s -Destination C:/r', 'cpi a -FromSession $s -Destination .', 'Get-CimInstance Win32_OS -ComputerName box',
  'powershell -Command "Invoke-Command -ComputerName box {ls}"', 'winrs -r:box dir', 'psexec \\\\box cmd', 'wmic /node:box os get',
  'bash scripts/remote/remote-sync.sh', 'curl -O sftp://10.0.0.5/r/a.zip',
  // Round 4, Codex re-check: git network commands are refused unless their only remote is a plain name (or a local path),
  // with no setting that rewrites it; ssh-keyscan; PowerShell remoting by position or by a short flag; past redirects;
  // inside `bash -c "if …"`; a one-letter host.
  'git ls-remote git://pc2/repo.git', 'git ls-remote https://pc2/repo.git', 'git clone https://github.com/a/b.git',
  'git ls-remote //pc2/share/repo.git', 'git fetch \\\\pc2\\share\\repo.git', 'git -c url.ssh://box/repo.git.insteadOf=origin ls-remote origin',
  'git --config-env=remote.origin.url=REPO ls-remote origin', 'GIT_CONFIG_PARAMETERS="\'url.box:.insteadof\'=\'origin\'" git fetch origin',
  'git submodule update --init', 'ssh-keyscan pc2', 'New-CimSession pc2', 'Get-PSSession pc2', 'Restart-Computer pc2',
  'Get-CimInstance Win32_OperatingSystem -Com pc2', 'rsync -a ./src/ x:/r/', 'ssh</dev/null box hostname', 'git ls-remote 2>/dev/null box:r.git',
  'bash -c "if ssh box true; then echo ok; fi"', 'cp a.zip -To $s',
  // Round 4, last route: a network path in any word, whatever the command (a share of the second PC is the second PC).
  'copy a.zip \\\\pc2\\share\\', "cp a.zip '\\\\pc2\\share\\'", 'Get-ChildItem //pc2/share', 'type \\\\?\\UNC\\pc2\\share\\a.txt',
  'Get-Item Microsoft.PowerShell.Core\\FileSystem::\\\\pc2\\share', 'net use Z: \\\\pc2\\share', 'grep -r x //pc2/share',
  'New-PSDrive -Name Z -PSProvider FileSystem -Root \\\\pc2\\share', 'robocopy . \\\\10.0.0.5\\c$\\r', 'git clone file://pc2/share/r.git',
  // The rule before round 4 still holds beside it: a remote tool's name with the saved host's name, even in quoted text.
  'gh pr comment 12 --body "then run ssh pc2 by hand"',
];
// No remote tool: allowed in the same refused bot session.
const LOCAL = [
  'npm test', 'echo pc2', `git ${P} -u origin topic`, `git ${P} origin main:main`, `git ${P} origin $(git branch --show-current)`, 'git fetch',
  'git pull --rebase origin main', 'git show HEAD:hooks/a.js', 'git log --oneline -3', 'git config --get remote.origin.url',
  'git -C ../x fetch origin', 'rsync -a ./src/ ./out/', 'grep -n ssh hooks/a.js', 'rg ssh .',
  'git fetch --filter=blob:none origin', 'git fetch -t origin main:main', 'cp -fr dir ./out', 'cp -t build a.txt', 'rg "ssh" .',
  'git log --grep=ssh', 'git clone ../other ./copy', 'dir \\\\?\\C:\\long\\path', 'node -e "run(); // note"', 'curl -s https://example.com/a',
  'echo hi > \\\\.\\NUL', 'git ls-remote --heads origin', `git ${P} --force-with-lease origin topic`,
  'ls ~/.ssh', 'ssh-keygen -l -f key.pub', 'git commit -m "close the ssh route"', 'gh pr comment 12 --body "the ssh route is closed; pass -ComputerName to icm"',
  `git commit -m "say git ${P} box:r in the notes"`, 'cp -r a b', 'Copy-Item a b', `node ${path.join(ROOT, 'scripts', 'remote', 'second-pc.mjs')} host .`,
];

test('round 4: a refused bot session reaches no remote tool, whatever host it names (the four probes first)', async () => {
  const w = work();
  const bot = { ...w.env, ...BOT };
  // The real hook, real bot-session check and real botAsk, as Claude Code runs it: the four probes are refused.
  for (const command of PROBES) {
    const g = guard(w, bot, command, command.startsWith('icm') ? 'PowerShell' : 'Bash');
    assert.equal(g.decision, 'deny', command);
    assert.match(g.reason, /^SECOND-PC: refused — this bot session may not use the second PC \(pc2\)/, command);
  }
  // The whole rule, through decide() with a refused answer.
  for (const command of REMOTE) {
    const ask = refusedAsk();
    const reason = await guardLib.decide({ command, cwd: w.repo, env: bot, ask, mayBeBot: () => true });
    assert.match(String(reason), /^SECOND-PC: refused — this bot session may not use the second PC/, command);
    assert.equal(ask.calls, 1, command);
  }
  // A repository with no second PC saved: the refused bot session still reaches no remote host.
  const bare = work({ host: '' });
  const g = guard(bare, { ...bare.env, ...BOT }, 'ssh 10.0.0.5 ls');
  assert.equal(g.decision, 'deny');
  assert.match(g.reason, /^SECOND-PC: refused — this bot session may not use the second PC: /);
});

test('round 4: in the refused bot session, local work and git to a remote by its name stay allowed', async () => {
  const w = work();
  for (const command of LOCAL) {
    const ask = refusedAsk();
    assert.equal(await guardLib.decide({ command, cwd: w.repo, env: { ...w.env, ...BOT }, ask, mayBeBot: () => true }), null, command);
  }
  assert.equal(guard(w, { ...w.env, ...BOT }, `git ${P} -u origin topic`).decision, 'allow');
});

// Round 4, Codex re-check (A): an Orca worker that is no bot's has the launch variables that may make a bot session. It
// must start no process and ask nothing, for an ordinary command or a remote one; a bot session asks nothing for an
// ordinary command. Every child process the guard could start is counted, on a fresh load of the guard.
test('round 4: an Orca worker that is no bot\'s starts no process and asks nothing; a bot session asks nothing for local work', async () => {
  const w = work();
  const cp = req('node:child_process');
  const started = [], kept = {};
  for (const k of ['spawnSync', 'execFileSync', 'execSync', 'spawn', 'execFile', 'exec']) { kept[k] = cp[k]; cp[k] = (...a) => { started.push(`${k} ${a[0]}`); return kept[k](...a); }; }
  try {
    delete req.cache[guardFile];
    const fresh = req(guardFile);
    const data = path.join(w.dir, 'orca-data');
    fs.mkdirSync(data, { recursive: true });
    const worker = { ...w.env, ORCA_AGENT_SESSION_ID: 'worker-1', ORCA_TERMINAL_HANDLE: 'structworker_abc', ORCA_USER_DATA_PATH: data };
    for (const command of [...LOCAL, ...PROBES, 'cp -fr dir ./out', 'scp ./a.zip pc2:C:/r/', 'copy a.zip \\\\pc2\\share\\']) {
      const ask = refusedAsk();
      assert.equal(await fresh.decide({ command, cwd: w.repo, env: worker, ask }), null, command);
      assert.equal(ask.calls, 0, command);
    }
    assert.deepEqual(started, [], 'no child process');
    // A bot session: local work never reaches botAsk (a remote tool's name alone costs the two git config reads it did
    // before round 4, nothing more).
    for (const command of LOCAL) {
      const ask = refusedAsk();
      assert.equal(await fresh.decide({ command, cwd: w.repo, env: { ...w.env, ...BOT }, ask }), null, command);
      assert.equal(ask.calls, 0, command);
    }
  } finally {
    Object.assign(cp, kept);
    delete req.cache[guardFile];
  }
});

test('round 4: a normal session and a bot session the owner allows are unchanged; a normal session pays nothing', async () => {
  // A normal session: every remote command is allowed, and nothing is asked (no botAsk, so no file read, no child process).
  const w = work();
  for (const command of [...REMOTE, ...LOCAL]) {
    const ask = refusedAsk();
    assert.equal(await guardLib.decide({ command, cwd: w.repo, env: w.env, ask }), null, command);
    assert.equal(ask.calls, 0, command);
  }
  for (const command of PROBES) assert.equal(guard(w, w.env, command).decision, 'allow', command);
  // An Orca session that is no bot's (botAsk null): allowed.
  for (const command of PROBES) assert.equal(await guardLib.decide({ command, cwd: w.repo, env: w.env, ask: () => null, mayBeBot: () => true }), null, command);
  // A bot session the owner's standing setting allows: allowed, by the real hook.
  const on = work({ said: 'The bot may use the second PC.' });
  for (const command of [...PROBES, 'scp ./a.zip pc2:C:/r/']) assert.equal(guard(on, { ...on.env, ...BOT }, command).decision, 'allow', command);
});

// 2026-12-17 (owner, item 3 after 1.6.0: PR 114's "known, safe side", 114-1): "a git remote given by a plain name is not
// checked to be a saved remote; it reaches a network only through an `insteadOf` the owner saved himself." In a refused
// bot session a plain name now passes only as a saved remote whose addresses do not name the second PC.
test('[114-1] in a refused bot session, a plain name that is no saved remote, or a saved remote at the second PC, is refused', async () => {
  const w = work();
  const git = (...a) => execFileSync('git', a, { cwd: w.repo, encoding: 'utf8', windowsHide: true, env: w.env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  // An insteadOf the repository holds turns a bare word into the second PC's address; the word is no saved remote.
  git('config', 'url.ssh://pc2/C:/r/App.insteadOf', 'box');
  git('remote', 'add', 'there', 'ssh://pc2/C:/r/App');
  git('remote', 'add', 'mirror', 'https://example.invalid/m.git');
  git('remote', 'set-url', '--push', 'mirror', 'me@pc2:C:/r/App');
  for (const [command, why] of [['git fetch box', /"box", which is no saved remote here/], [`git ${P} box main`, /"box", which is no saved remote here/],
    ['git ls-remote there', /"there", a saved remote whose address is the second PC/], [`git ${P} mirror topic`, /"mirror", a saved remote whose address is the second PC/]]) {
    const ask = refusedAsk();
    const reason = await guardLib.decide({ command, cwd: w.repo, env: { ...w.env, ...BOT }, ask, mayBeBot: () => true });
    assert.match(String(reason), /^SECOND-PC: refused — this bot session may not use the second PC/, command);
    assert.match(String(reason), why, command);
  }
  // A saved remote elsewhere stays allowed.
  assert.equal(await guardLib.decide({ command: 'git fetch origin', cwd: w.repo, env: { ...w.env, ...BOT }, ask: refusedAsk(), mayBeBot: () => true }), null);
  // Codex review round 1 of PR 2 (notes 4, 5): after a change of folder the repository git reads is not certain: refused.
  // A -C folder is read where the shell puts it, `~` too.
  const pc2Repo = (dir) => {
    fs.mkdirSync(dir, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: dir, windowsHide: true, env: w.env });
    execFileSync('git', ['remote', 'add', 'origin', 'ssh://pc2/C:/r/App'], { cwd: dir, windowsHide: true, env: w.env });
  };
  pc2Repo(path.join(w.repo, 'child'));
  const home = path.join(w.dir, 'home-of-bot');
  pc2Repo(path.join(home, 'work'));
  const botEnv = { ...w.env, ...BOT, HOME: home, USERPROFILE: home };
  // Codex review round 2 of PR 2: a cd inside a quoted shell line, and a `~` folder (quoted, the shell keeps `~` as it is).
  for (const [command, why] of [['cd child && git fetch origin', /after a change of folder/], ['git -C child fetch origin', /"origin", a saved remote whose address is the second PC/],
    ['bash -c "cd child && git fetch origin"', /after a change of folder/],
    ['git -C ~/work fetch origin', /a -C folder that starts with ~/], ['git -C "~/work" fetch origin', /a -C folder that starts with ~/], ['git -C ~other/work fetch origin', /a -C folder that starts with ~/]]) {
    const reason = await guardLib.decide({ command, cwd: w.repo, env: botEnv, ask: refusedAsk(), mayBeBot: () => true });
    assert.match(String(reason), why, command);
  }
  // A session the owner's setting allows is unchanged.
  assert.equal(await guardLib.decide({ command: 'git fetch box', cwd: w.repo, env: { ...w.env, ...BOT }, ask: () => ({ allowed: true }), mayBeBot: () => true }), null);
});
