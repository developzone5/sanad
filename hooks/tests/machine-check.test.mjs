// machine-check.test.mjs — the startup machine check that works when Node.js is missing (2026-12-11, owner, any machine).
// What it proves, by behaviour:
//  - hooks.json runs the check on startup only, in shell form (no "args"), so no Node.js is needed to start it, and with
//    the host's default shell (no "shell" field): Git Bash or sh, or PowerShell when Git Bash is not installed;
//  - the command text uses only syntax that sh, bash, Windows PowerShell 5.1 and pwsh 7 read the same way;
//  - in every shell present here, with Node.js and Git on PATH it prints the intro, a node version line, a git version line
//    and the rule line; with neither on PATH it prints the intro and the rule line only; the exit code is 0 both times.
// A shell that is not installed here is skipped with its reason. Each run gets its own PATH; nothing outside a temp folder
// is written.
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const WIN = process.platform === 'win32';
const hooks = JSON.parse(fs.readFileSync(path.join(ROOT, 'hooks', 'hooks.json'), 'utf8')).hooks;
const entries = hooks.SessionStart.flatMap((g) => g.hooks.map((h) => ({ ...h, matcher: g.matcher })));
const check = entries.find((h) => /^echo 'Sanad machine check/.test(h.command));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-machine-check-'));
const EMPTY = path.join(tmp, 'empty-bin');   // a PATH folder with nothing in it: no node, no git
fs.mkdirSync(EMPTY);
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const INTRO = 'Sanad machine check (Node.js, then Git; a missing version line means that tool is missing):';

/** An executable on the PATH of this test (with PATHEXT on Windows), or null. */
function which(name) {
  const exts = WIN ? String(process.env.PATHEXT || '.EXE').split(';').filter(Boolean) : [''];
  for (const dir of String(process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const file = path.join(dir, name + ext);
      try { if (fs.statSync(file).isFile()) return file; } catch { /* not here */ }
    }
  }
  return null;
}

/** The environment of a run: this test's, with PATH replaced (every case spelling) and no plugin variables. */
function envWithPath(value) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.toUpperCase() === 'PATH' || /^CLAUDE_(PLUGIN_ROOT|PLUGIN_DATA|ENV_FILE)$/.test(k)) delete env[k];
  env.PATH = value;
  return env;
}

// Git's own bash on Windows, found from git itself (as plugin.test.mjs does); bash from PATH elsewhere.
function gitBash() {
  const exec = spawnSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true });
  if (exec.status !== 0) return null;
  const found = path.resolve(exec.stdout.trim(), '..', '..', '..', 'usr', 'bin', 'bash.exe');
  return fs.existsSync(found) ? found : null;
}
function windowsPowerShell() {
  const file = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return fs.existsSync(file) ? file : null;
}
function pwsh() {
  const onPath = which('pwsh');
  if (onPath) return onPath;
  const file = WIN ? path.join(process.env.ProgramFiles || 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe') : '/usr/bin/pwsh';
  return fs.existsSync(file) ? file : null;
}

// The shells Claude Code runs a shell-form hook in: `sh -c` on macOS and Linux, Git Bash on Windows, PowerShell when Git
// Bash is not installed (docs: hooks, exec form and shell form). bash on macOS and Linux and pwsh 7 are covered too.
const SHELLS = [
  { name: 'sh', exe: WIN ? null : (fs.existsSync('/bin/sh') ? '/bin/sh' : which('sh')), why: 'Windows runs Git Bash, not sh', args: (c) => ['-c', c] },
  { name: 'bash', exe: WIN ? gitBash() : which('bash'), why: 'bash is not installed', args: (c) => ['-c', c] },
  { name: 'Windows PowerShell 5.1', exe: WIN ? windowsPowerShell() : null, why: 'Windows PowerShell is Windows only', args: (c) => ['-NoProfile', '-NonInteractive', '-Command', c] },
  { name: 'pwsh 7', exe: pwsh(), why: 'pwsh is not installed', args: (c) => ['-NoProfile', '-NonInteractive', '-Command', c] },
];

/** The PATH of a run without the tools: the empty folder, plus pwsh's own install folder when it holds no node or git. */
function barePath(shell) {
  if (shell.name !== 'pwsh 7') return EMPTY;
  const own = path.dirname(fs.realpathSync(shell.exe));
  const holds = (n) => ['', '.exe', '.cmd'].some((ext) => fs.existsSync(path.join(own, n + ext)));
  return holds('node') || holds('git') ? EMPTY : [EMPTY, own].join(path.delimiter);
}

function run(shell, pathValue) {
  // No input: the check never reads it, and a shell that ends before the input is written breaks the write (EPIPE, the
  // second three-system run, sh on Linux with an empty PATH). The host's own input is the host's to write.
  const r = spawnSync(shell.exe, shell.args(check.command), {
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8', env: envWithPath(pathValue), windowsHide: true, timeout: 60000,
  });
  assert.equal(r.error, undefined, String(r.error));
  return { status: r.status, lines: r.stdout.split(/\r?\n/).filter((l) => l.trim()), stderr: r.stderr };
}

test('hooks.json runs the machine check on startup only, in shell form, with the default shell', () => {
  assert.ok(check, 'a SessionStart entry whose command starts with the machine check echo');
  assert.equal(check.matcher, 'startup');
  assert.equal(check.type, 'command');
  assert.equal(check.args, undefined, 'no args: the host runs it through a shell, no Node.js needed');
  assert.equal(check.shell, undefined, 'no shell field: Git Bash or sh, or PowerShell when Git Bash is missing');
  assert.ok(check.timeout > 0 && check.timeout <= 90);
});

test('the command text uses only syntax every shell reads the same way', () => {
  const cmd = check.command;
  // No chaining, pipes, variables, redirection, escapes or double quotes anywhere: sh and PowerShell differ on each.
  assert.doesNotMatch(cmd, /&&|[$<>|`"\\]/);
  assert.match(cmd, /^[\x20-\x7e]+$/, 'plain ASCII: no smart quotes, which PowerShell reads as quotes');
  // Statements outside quotes are exactly: echo '...'; node --version; git --version; echo '...'
  const outside = cmd.replace(/'[^']*'/g, "''");
  assert.equal(outside, "echo ''; node --version; git --version; echo ''");
  assert.ok(cmd.startsWith(`echo '${INTRO}'`));
});

for (const shell of SHELLS) {
  test(`${shell.name}: with Node.js and Git, a version line for each; without them, the intro and the rule only; exit 0`, (t) => {
    if (!shell.exe) return t.skip(shell.why);
    const node = path.dirname(process.execPath);
    const git = which('git');
    if (!git) return t.skip('git is not on the PATH of this test');
    const withTools = [node, path.dirname(git), process.env.PATH].join(path.delimiter);
    const rule = /^If Node\.js or Git is missing: tell the developer in one line and offer the official install command, run only after the developer says yes\. Node\.js 20 or newer: Windows winget install OpenJS\.NodeJS\.LTS; macOS brew install node .*Git: Windows winget install Git\.Git; macOS xcode-select --install; Linux the system package manager \(for example sudo apt install git\)\.$/;

    const ok = run(shell, withTools);
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(ok.lines[0], INTRO);
    assert.ok(ok.lines.some((l) => /^v\d+\.\d+\.\d+$/.test(l.trim())), `a node version line in ${JSON.stringify(ok.lines)}`);
    assert.ok(ok.lines.some((l) => /^git version \d/.test(l.trim())), `a git version line in ${JSON.stringify(ok.lines)}`);
    assert.match(ok.lines.at(-1), rule);
    assert.equal(ok.lines.length, 4, JSON.stringify(ok.lines));

    const bare = run(shell, barePath(shell));
    assert.equal(bare.status, 0, bare.stderr);
    assert.equal(bare.lines.length, 2, `only the intro and the rule: ${JSON.stringify(bare.lines)}`);
    assert.equal(bare.lines[0], INTRO);
    assert.match(bare.lines[1], rule);
    assert.ok(!bare.lines.some((l) => /^v\d+\./.test(l.trim()) || /^git version/.test(l.trim())));
  });
}
