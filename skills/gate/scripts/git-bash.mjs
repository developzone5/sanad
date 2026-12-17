// git-bash.mjs — the bash every Sanad run uses on Windows: Git's own, found from Git's install folder, never by the bare name.
//
// 2026-11-15 (release 6 on the test machine): on Windows, `bash` on PATH can be the WSL launcher
// (C:\Windows\System32\bash.exe). Over ssh it came first, Git's usr\bin was not on PATH, and every script run
// through plain `bash` failed (exit 1) without reaching its first line. Git's own bash is used instead, with its
// tools (sed, grep, ssh) put first on PATH for that run. Elsewhere, plain `bash`.
// 2026-12-18 (owner): "make Sanad find Git Bash itself (from Git's install path), never by the bare name, and refuse with
// one clear line when there is none". With no Git for Windows this throws NO_GIT_BASH (before: plain `bash`), and a
// command that names bash itself gets Git's: by its full path (`bash test.sh`), or, in a shell line, with Git's bin folder
// first on PATH (bashFirst here, bashThere for a line sent to a Windows second PC). That folder holds only bash, sh and
// git, so no other program changes.
// This file imports only Node's own modules: red-proof.mjs copies it to the test machine (proofScripts).
import fs from 'node:fs';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';

const WHY = 'no Git for Windows with bash was found (looked from `git --exec-path` and in the usual install folders): install Git for Windows, then run it again';
export const NO_GIT_BASH = `NO GIT BASH: ${WHY}`;
const askGit = () => { try { return execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };

let found;
/**
 * { exe, tools, bin }: Git's bash, the folder of its tools, and the folder whose bash.exe sets those tools up by itself.
 * Off Windows { exe: 'bash', tools: '', bin: '' }. Throws NO_GIT_BASH. `machine`: a test's own platform, env, execPath, exists.
 */
export function gitBash(machine) {
  if (found && !machine) return found;
  const { platform = process.platform, env = process.env, execPath = askGit, exists = fs.existsSync } = machine || {};
  if (platform !== 'win32') return { exe: 'bash', tools: '', bin: '' };
  const w = path.win32, exec = execPath();
  const folders = [env.ProgramFiles, env.ProgramW6432, env['ProgramFiles(x86)'], env.LOCALAPPDATA && w.join(env.LOCALAPPDATA, 'Programs')];
  for (const root of [...(exec ? [w.resolve(exec, '..', '..', '..')] : []), ...folders.filter(Boolean).map((d) => w.join(d, 'Git'))]) {
    const tools = w.join(root, 'usr', 'bin'), bin = w.join(root, 'bin');
    if (!exists(w.join(tools, 'bash.exe'))) continue;
    const got = { exe: w.join(tools, 'bash.exe'), tools, bin: exists(w.join(bin, 'bash.exe')) ? bin : tools };
    if (!machine) found = got;
    return got;
  }
  throw new Error(NO_GIT_BASH);
}

function pathFirst(env, dir) {
  const out = { ...env };
  const key = Object.keys(out).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  out[key] = dir + path.delimiter + (out[key] || '');
  return out;
}

// The environment for one script run: `env` with Git's tools first on PATH (Windows names it Path or PATH).
export function bashEnv(env = process.env) {
  const { tools } = gitBash();
  return tools ? pathFirst(env, tools) : env;
}

// `bash` as a program of a shell line: its first word, or the word after an operator, `call`, or a shell's own -c or /c.
// A folder or an argument that holds the word ("D:\Git Bash Projects") is none.
const IN_LINE = /(?:^|[&|(;]|(?:^|\s)(?:\/[ck]|-c|-command)\s)\s*(?:call\s+)?"?bash(?:\.exe)?(?=[\s"&|)<>]|$)/i;
const SHELL = /^(?:cmd|powershell|pwsh)(?:\.exe)?$/i;
/**
 * A project command on Windows that names bash, as `argv`'s program or in a shell `line` (or a shell's words in `argv`):
 * { argv, env } with Git's bin folder first on PATH and the program by its full path. Any other command: both as given.
 */
export function bashFirst({ argv, line }, env = process.env) {
  if (process.platform !== 'win32') return { argv, env };
  const [program = '', ...rest] = (argv || []).map(String);
  const alone = /^bash(?:\.exe)?$/i.test(program);
  const shellLine = line !== undefined ? line : SHELL.test(path.win32.basename(program)) ? rest.join(' ') : '';
  if (!alone && !IN_LINE.test(shellLine)) return { argv, env };
  const { bin } = gitBash();
  return { argv: alone ? [path.join(bin, 'bash.exe'), ...rest] : argv, env: pathFirst(env, bin) };
}

// Asked of a Windows second PC's cmd.exe: Git's bin folder there, from Git's install path, then the usual install folder,
// each only when its bash is there. The mark keeps it apart from a login banner.
const ASK_THERE = `(for /f "delims=" %i in ('git --exec-path') do @if exist "%i\\..\\..\\..\\bin\\bash.exe" echo GITBIN=%i\\..\\..\\..\\bin) & if exist "%ProgramFiles%\\Git\\bin\\bash.exe" echo GITBIN=%ProgramFiles%\\Git\\bin`;
/**
 * A line for a Windows second PC's cmd.exe that names bash, with Git's bin folder there first on its PATH (after a pinned
 * Node's folder): { line }, or { why } when there is no Git Bash there, or { lost } when that PC did not answer. A line
 * that does not name bash comes back as it is, with nothing asked. `ssh`: the program; `head`: its words up to the host.
 */
export async function bashThere(line, { ssh = 'ssh', head = [], cwd } = {}) {
  if (!IN_LINE.test(line)) return { line };
  const r = await new Promise((resolve) => execFile(ssh, [...head, ASK_THERE], { cwd, encoding: 'utf8', windowsHide: true, timeout: 30000 }, (error, stdout) => resolve({ error, stdout: String(stdout || '') })));
  if (r.error && (r.error.code === 255 || typeof r.error.code !== 'number')) return { lost: String(r.error.code || r.error.signal || 'no answer') };
  const said = /^GITBIN=([A-Za-z]:[\\/][^"%\r\n]*)/m.exec(r.stdout);
  if (!said) return { why: `NO GIT BASH: on ${String(head[head.length - 1] || 'the second PC')}, ${WHY}` };
  const bin = path.win32.resolve(said[1].trim());
  const pinned = /^set "PATH=([^"%]*);%PATH%" && /.exec(line);
  return { line: `set "PATH=${pinned ? `${pinned[1]};` : ''}${bin};%PATH%" && ${pinned ? line.slice(pinned[0].length) : line}` };
}
