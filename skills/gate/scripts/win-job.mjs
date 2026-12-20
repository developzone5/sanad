// win-job.mjs — on Windows, every process a run starts ends with the run (2026-12-17, owner, item 1 after 1.6.0).
//
// The owner's rule: "Windows: when a run ends or is stopped, every process the run started is gone, and nothing Sanad did
// not start is touched. Stop by process id only, never by name." Before this, a run on Windows was stopped with
// `taskkill /T`, which walks the live parent links only: a process whose parent had already ended was left running, and
// after a normal end nothing was stopped at all (evidence family 11, PR 113).
//
// How (owner's choice D1: "the Windows job box"): the run starts inside a Windows job object, Windows' own box for a group
// of processes. A small wrapper (CS below, built once per PC by builtBox; PowerShell's BOX when it cannot be built) makes
// a job that ends every process in it when its last handle closes (KILL_ON_JOB_CLOSE), puts itself in that job, and only then starts the run's command. Every process the command
// starts joins the job, also after its own parent ends; none may leave it (no breakaway). The wrapper holds the only
// handle, so when it ends (the command ended, or Sanad stopped the wrapper by its process id) Windows ends every process
// still in the box. A process outside the box is never named and never touched.
//
// The wrapper's parent is read from Windows itself (the process that created it), never from a value handed over. It
// starts nothing when that parent has already ended, or when the process now under its id started after the wrapper did
// (the id was given to another program), and it ends when that parent ends (watched through its handle).
//
// Codex PR 1 review, round 2 (2026-12-17; the simple safe fix after a second finding in one family): the wrapper starts the
// command itself, with the command line Node would have built (libuv's quoting) and the environment it was given, minus
// the three values that carry the command (SANAD_JOB_FILE, SANAD_JOB_ARGS, SANAD_JOB_KEEP), and with what PowerShell
// itself changes as it starts put back (PS_CHANGES). No Node launcher runs between them, so nothing
// of the caller's (NODE_OPTIONS, one name in two cases) reaches a process the command did not start, and no text is cut.
//
// Kept as it was: off Windows nothing changes; a program, or the cmd.exe that starts it, that cannot be found starts as
// before (the caller gets its own ENOENT); a command line Windows would refuse starts as before (the caller gets its own
// error). CI on PR 115, owner's term "never a run without the box": where Windows refuses the box (a policy that blocks
// it), the command does not start (exit 127), and one `JOB:` line on its error output says why. Before, it ran unwatched.
// The wrapper's text lives here, not in a .ps1 file, so the proof's copy to the second PC (red-proof proofScripts, which
// follows this file's import) carries it, and it is handed over encoded (-EncodedCommand), which a script policy does not bind.
// Cost per run, measured on the owner's PC (2026-12-17): about 1,450 ms more through PowerShell, 86 ms through the built box.
//
// 2026-12-20 (owner, 1.6.4 item 8): "Start each pc2 job with its whole process tree at above-normal priority. Measured on
// pc2: 26.7 s at normal, 19.3 s raised; raising only the first process did not help. Touch no other process." Windows
// gives a new process normal priority whatever its parent's (above normal is not passed on), so the box does it: with
// SANAD_JOB_PRIORITY=abovenormal in the run's environment, the box raises the command and then, every 100 ms while it runs,
// each process in its own job (the job's list of processes), never one outside it. The value stays in the command's
// environment, so a box that a process of the run starts raises its own run too. Only the second PC's runs set it
// (raised-run.mjs, and red-proof.mjs --above-normal there); a run on this PC keeps normal priority, as before.
//
// Author: Eng. Mohammed Almutairi - Developzone.net
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { spawnCommand, findWindowsCommand, commandFor } from './win-command.mjs';
import { bashFirst } from './git-bash.mjs';

// The box, in C# 5 (the compiler every Windows has: .NET Framework 4's csc.exe, also what PowerShell's Add-Type uses):
// a job that ends its processes when its last handle closes, with this process in it (the handle is kept in a static
// field, so it closes only when this process ends), this process's parent id as Windows recorded it, and Run, which
// starts the command and waits for it. Every failure of the box is a reason in words, never a stop.
//
// CI on PR 115 (2026-12-17): the box was this C# handed to PowerShell, which compiled it again for every run: about 1.5 s
// more per run (owner's PC: 140 ms plain, 1,600 ms boxed), and the compiles loaded GitHub's Windows machine until timed
// tests failed and gate-4 ran past its 15 minutes (5.5 on main). Owner's terms: the box is compiled once per PC into
// Sanad's own state folder, checked against its hash before every use, built again when this source changes, and
// PowerShell (as before) when it cannot be built, said in one line. Never a run without the box.
const CS = `using System; using System.Diagnostics; using System.Runtime.InteropServices;
public static class SanadJob {
  [StructLayout(LayoutKind.Sequential)] struct Basic { public long A; public long B; public uint LimitFlags; public UIntPtr C; public UIntPtr D; public uint E; public UIntPtr F; public uint G; public uint H; }
  [StructLayout(LayoutKind.Sequential)] struct Io { public ulong A, B, C, D, E, F; }
  [StructLayout(LayoutKind.Sequential)] struct Ext { public Basic Limits; public Io Counters; public UIntPtr A, B, C, D; }
  [StructLayout(LayoutKind.Sequential)] struct Info { public IntPtr A; public IntPtr B; public IntPtr C; public IntPtr D; public IntPtr Id; public IntPtr ParentId; }
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref Ext info, uint size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int infoClass, ref Info info, int size, out int written);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint size, IntPtr returned);
  static IntPtr job;
  // 1.6.4 item 8: every process in this box but the box itself at above-normal priority (the box's own list of processes,
  // JobObjectBasicProcessIdList), so no process outside the box is ever named or touched. Returns how many it raised now.
  public static int Raise(int self) {
    int raised = 0; IntPtr list = IntPtr.Zero; int most = 4096;
    try {
      int size = 8 + IntPtr.Size * most; list = Marshal.AllocHGlobal(size);
      if (!QueryInformationJobObject(job, 3, list, (uint)size, IntPtr.Zero)) return 0;
      int count = Marshal.ReadInt32(list, 4);
      for (int i = 0; i < count && i < most; i++) {
        int id = (int)Marshal.ReadIntPtr(list, 8 + i * IntPtr.Size).ToInt64();
        if (id == self || id == 0) continue;
        try { using (Process p = Process.GetProcessById(id)) { if (p.PriorityClass != ProcessPriorityClass.AboveNormal) { p.PriorityClass = ProcessPriorityClass.AboveNormal; raised++; } } } catch (Exception) { }
      }
    } catch (Exception) { } finally { if (list != IntPtr.Zero) Marshal.FreeHGlobal(list); }
    return raised;
  }
  public static string Box() {
    job = CreateJobObject(IntPtr.Zero, null);
    if (job == IntPtr.Zero) return "CreateJobObject failed (" + Marshal.GetLastWin32Error() + ")";
    Ext info = new Ext(); info.Limits.LimitFlags = 0x2000;
    if (!SetInformationJobObject(job, 9, ref info, (uint)Marshal.SizeOf(typeof(Ext)))) return "SetInformationJobObject failed (" + Marshal.GetLastWin32Error() + ")";
    if (!AssignProcessToJobObject(job, GetCurrentProcess())) return "AssignProcessToJobObject failed (" + Marshal.GetLastWin32Error() + ")";
    return "";
  }
  public static int Parent() {
    Info info = new Info(); int written;
    return NtQueryInformationProcess(GetCurrentProcess(), 0, ref info, Marshal.SizeOf(typeof(Info)), out written) == 0 ? info.ParentId.ToInt32() : -1;
  }
  public static int Run(string file, string words) {
    string why;
    try { why = Box(); } catch (Exception e) { why = e.Message; }
    if (why.Length > 0) { Console.Error.WriteLine("JOB: no job box for this run (" + why + "); the run does not start"); return 127; }
    Process parent = null;
    try {
      Process me = Process.GetCurrentProcess();
      Process p = Process.GetProcessById(Parent()); IntPtr handle = p.Handle;
      if (!p.HasExited && p.StartTime <= me.StartTime) parent = p;
    } catch (Exception) { parent = null; }
    if (parent == null) { Console.Error.WriteLine("JOB: the Sanad process that asked for this run has ended; the run does not start"); return 1; }
    ProcessStartInfo start = new ProcessStartInfo();
    start.FileName = file; start.Arguments = words; start.UseShellExecute = false; start.WorkingDirectory = Environment.CurrentDirectory;
    Process run;
    int self = Process.GetCurrentProcess().Id;
    bool raise = string.Equals(Environment.GetEnvironmentVariable("SANAD_JOB_PRIORITY"), "abovenormal", StringComparison.OrdinalIgnoreCase);
    try { run = Process.Start(start); } catch (Exception e) { Console.Error.WriteLine("JOB: the command could not start (" + e.Message + ")"); return 127; }
    if (raise) Raise(self);
    while (!run.WaitForExit(100)) { if (parent.HasExited) return 1; if (raise) Raise(self); }
    return run.ExitCode;
  }
  public static int Main() {
    string file = Environment.GetEnvironmentVariable("SANAD_JOB_FILE"), words = Environment.GetEnvironmentVariable("SANAD_JOB_ARGS");
    foreach (string name in new string[] { "SANAD_JOB_FILE", "SANAD_JOB_ARGS", "SANAD_JOB_KEEP" }) Environment.SetEnvironmentVariable(name, null);
    if (string.IsNullOrEmpty(file)) { Console.Error.WriteLine("JOB: the box was given no command"); return 127; }
    return Run(file, words == null ? "" : words);
  }
}
`;
// When the box cannot be built: PowerShell compiles the same C# for this run and runs it (as before the build). If even
// that fails, the command does not start: one JOB line, exit 127 (never a run without the box).
const BOX = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$file = $env:SANAD_JOB_FILE; $words = [string]$env:SANAD_JOB_ARGS; $keep = $env:SANAD_JOB_KEEP
foreach ($name in 'SANAD_JOB_FILE', 'SANAD_JOB_ARGS', 'SANAD_JOB_KEEP') { [Environment]::SetEnvironmentVariable($name, $null, 'Process') }
foreach ($k in (ConvertFrom-Json $keep)) { [Environment]::SetEnvironmentVariable($k.n, $k.v, 'Process') }
try { Add-Type -TypeDefinition @'
${CS}
'@ } catch {
  [Console]::Error.WriteLine("JOB: no job box for this run ($($_.Exception.Message)); the run does not start")
  exit 127
}
exit [SanadJob]::Run($file, $words)
`;
// `exit`, not [Environment]::Exit: the latter costs PowerShell about 2.3 s to end (measured 2026-12-17).
const ENCODED = Buffer.from(BOX, 'utf16le').toString('base64');
const WINDIR = () => process.env.SystemRoot || 'C:\\Windows';
const POWERSHELL = () => path.join(WINDIR(), 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

// The built box: <Sanad state folder of this PC's user>/win-job/box-<source>-<file>.exe, where <source> is the hash of CS
// (a changed CS is built again under a new name) and <file> the sha256 of the built file itself, checked before every use.
// The folder is the user's own (the account's home, not a HOME a test or a caller set), so every run on the PC shares one
// build; it is never in a project repository or a session folder.
const SOURCE_ID = createHash('sha256').update(CS).digest('hex').slice(0, 16);
const BOX_NAME = /^box-([0-9a-f]{16})-([0-9a-f]{64})\.exe$/;
const sha256 = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function boxFolder() {
  let home = '';
  try { home = os.userInfo().homedir; } catch { home = ''; }
  return path.join(home || os.homedir(), '.claude', 'state', 'win-job');
}
// .NET Framework 4's compiler, part of Windows since Windows 8 (the 64-bit one first).
function compiler() {
  for (const kind of ['Framework64', 'Framework']) {
    const file = path.join(WINDIR(), 'Microsoft.NET', kind, 'v4.0.30319', 'csc.exe');
    if (fs.existsSync(file)) return file;
  }
  return '';
}
const said = new Set();
const sayOnce = (line) => { if (!said.has(line)) { said.add(line); process.stderr.write(line + '\n'); } };

/**
 * The built box for this source: { file } once its hash is checked, else { why } (then the PowerShell box runs). A file
 * whose content does not match the hash in its name is never run: it is removed and the box is built again. A build is
 * tried once before it is used (a policy that blocks programs in the user's folder makes it fail there, not in a run).
 * `dir` and `csc`: a test gives its own.
 */
export function builtBox({ dir = boxFolder(), csc = compiler() } = {}) {
  let tmp = '';
  try {
    fs.mkdirSync(dir, { recursive: true });
    for (const name of fs.readdirSync(dir).sort()) {
      const m = BOX_NAME.exec(name);
      if (!m || m[1] !== SOURCE_ID) continue;
      const file = path.join(dir, name);
      if (sha256(file) === m[2]) return { file };
      sayOnce(`JOB: ${file.replace(/\\/g, '/')} does not match its hash; it is not run, it is removed, and the box is built again`);
      fs.rmSync(file, { force: true });
    }
    if (!csc) return { why: 'the C# compiler of Windows (.NET Framework 4 csc.exe) is not on this PC' };
    tmp = path.join(dir, `build-${process.pid}-${randomBytes(4).toString('hex')}`);
    fs.writeFileSync(tmp + '.cs', CS);
    const built = spawnSync(csc, ['/nologo', '/target:exe', '/optimize+', `/out:${tmp}.exe`, `${tmp}.cs`], { encoding: 'utf8', timeout: 120000, windowsHide: true });
    if (built.error || built.status !== 0) return { why: `csc.exe could not build it (${built.error ? built.error.message : String(built.stdout || built.stderr || '').trim().split(/\r?\n/).pop() || 'exit ' + built.status})` };
    // Its hash is taken as csc wrote it, before its first start: the file tried, saved and returned must still be that file.
    const hash = sha256(tmp + '.exe');
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^SANAD_JOB_/i.test(name)));
    const tried = spawnSync(tmp + '.exe', [], { encoding: 'utf8', timeout: 60000, windowsHide: true, env });
    if (tried.error || tried.status !== 127) return { why: `the built box does not run on this PC (${tried.error ? tried.error.message : 'exit ' + tried.status})` };
    const file = path.join(dir, `box-${SOURCE_ID}-${hash}.exe`);
    try { fs.renameSync(tmp + '.exe', file); } catch (e) { if (!fs.existsSync(file)) throw e; }
    return sha256(file) === hash ? { file } : { why: 'the built box changed as it was saved' };
  } catch (e) {
    return { why: e.message };
  } finally {
    if (tmp) for (const end of ['.cs', '.exe']) { try { fs.rmSync(tmp + end, { force: true }); } catch { /* left for the next build */ } }
  }
}

// What the caller's own spawn would start: { file, args, verbatim }. A shell line goes to the shell exactly as Node sends it
// (child_process: process.env.comspec, or cmd.exe; `/d /s /c "<line>"`, verbatim); a program and its words as spawnCommand
// sends them (win-command.mjs commandFor: a .cmd or .bat through cmd.exe); a verbatim line as given.
function startOf(what, options, env, cwd, find) {
  if (what.line !== undefined) {
    const shell = process.env.comspec || 'cmd.exe';
    return /^(?:.*\\)?cmd(?:\.exe)?$/i.test(shell) ? { file: shell, args: ['/d', '/s', '/c', `"${what.line}"`], verbatim: true } : { file: shell, args: ['-c', String(what.line)], verbatim: false };
  }
  const argv = what.argv.map(String);
  if (options.windowsVerbatimArguments) return { file: argv[0], args: argv.slice(1), verbatim: true };
  return commandFor(argv, { env, cwd, resolve: find });
}

// One word of the Windows command line as libuv (Node) writes it (quote_cmd_arg): a word with no space, tab or " is kept as
// it is; else it is quoted, each " escaped with the backslashes before it doubled, and the trailing backslashes doubled.
// Read by UTF-16 unit, as Windows counts the line.
export function cmdWord(word) {
  const a = String(word);
  if (!a) return '""';
  if (!/[ \t"]/.test(a)) return a;
  if (!/["\\]/.test(a)) return `"${a}"`;
  let out = '"', slashes = 0;
  for (let i = 0; i < a.length; i++) {
    const ch = a[i];
    if (ch === '\\') { slashes++; continue; }
    out += ch === '"' ? '\\'.repeat(slashes * 2 + 1) + '"' : '\\'.repeat(slashes) + ch;
    slashes = 0;
  }
  return out + '\\'.repeat(slashes * 2) + '"';
}
const PS_CHANGES = ['PATHEXT', 'PSModulePath'];
// Windows' limit for a command line, the program's own word and the ending included (CreateProcess: 32767 UTF-16 units).
const WINDOWS_LINE = 32767;
// libuv looks for the program in the child's PATH, or this process's PATH when the child's environment has none.
const pathOf = (env) => Object.keys(env).some((k) => /^path$/i.test(k)) ? env : { ...env, PATH: process.env.PATH || '' };
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

/**
 * The file Node itself starts for a program name (libuv 1.48 and later, search_path), or '' when none: a name with a folder
 * is looked for there only; a bare name in the run's folder first only when Windows allows it for this process
 * (NeedCurrentDirectoryForExePath: not when NoDefaultCurrentDirectoryInExePath is set, as Claude Code sets it), then in each
 * PATH folder; the exact name when it has an extension, then .com, then .exe. Never a .cmd or .bat (Node does not start one).
 * CI on PR 115 (owner's question 5): the box used findWindowsCommand, which always looks in the run's folder first. With
 * that value set, a program of the command's name in the project folder ran in the box where Node runs the one on PATH.
 */
export function nodeFinds(name, { env = process.env, cwd = process.cwd(), here = !Object.keys(process.env).some((k) => /^NoDefaultCurrentDirectoryInExePath$/i.test(k)), exists = isFile } = {}) {
  const w = path.win32, word = String(name || '');
  if (!word) return '';
  const key = Object.keys(env).find((k) => /^path$/i.test(k));
  const folders = String(key === undefined ? '' : env[key]).split(';').map((d) => d.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean).map((d) => w.resolve(cwd, d));
  const dirs = /[\\/]/.test(word) ? [w.dirname(w.resolve(cwd, word))] : [...(here ? [w.resolve(cwd)] : []), ...folders];
  const base = w.basename(word);
  for (const dir of dirs) {
    if (w.extname(base) && exists(w.join(dir, base))) return w.join(dir, base);
    for (const ext of ['.com', '.exe']) if (exists(w.join(dir, base + ext))) return w.join(dir, base + ext);
  }
  return '';
}

/**
 * How to start one run so that every process it starts ends with it: { file, args, env } for spawn, or null when it starts
 * as before (not Windows; a program, or the cmd.exe that starts it, that cannot be found: the caller gets its own ENOENT; a
 * command line Windows would refuse: the caller gets its own error). `what`: { argv } (no shell) or { line } (a shell line).
 * `options`: the caller's spawn options (cwd, env, windowsVerbatimArguments).
 */
export function jobLaunch(what, options = {}, { platform = process.platform, find = findWindowsCommand, starts = nodeFinds, box = builtBox } = {}) {
  if (platform !== 'win32') return null;
  const env = options.env || process.env, cwd = options.cwd || process.cwd();
  const start = startOf(what, options, env, cwd, find);
  const file = start.file ? starts(start.file, { env: pathOf(env), cwd }) : '';
  if (!file) return null;
  const words = start.args.map((a) => (start.verbatim ? String(a) : cmdWord(a))).join(' ');
  if (cmdWord(file).length + 1 + words.length + 1 > WINDOWS_LINE) return null;
  const boxEnv = Object.fromEntries(Object.entries(env).filter(([name]) => !/^SANAD_JOB_(?:FILE|ARGS|KEEP)$/i.test(name)));
  const built = box();
  if (built.file) return { file: built.file, args: [], env: { ...boxEnv, SANAD_JOB_FILE: file, SANAD_JOB_ARGS: words } };
  sayOnce(`JOB: the box could not be built (${built.why}); runs use the PowerShell box, about 1.5 s slower each`);
  // The values PowerShell itself changes as it starts (it adds .CPL to PATHEXT and its own folders to PSModulePath, seen on
  // the second PC), put back as the caller gave them, or removed when it gave none, before the command starts.
  const keep = PS_CHANGES.map((n) => { const k = Object.keys(env).find((x) => x.toLowerCase() === n.toLowerCase()); return { n: k || n, v: k ? String(env[k]) : null }; });
  return {
    file: POWERSHELL(),
    // No -ExecutionPolicy: it binds script files only, and PowerShell hands it on to the command as
    // PSExecutionPolicyPreference (Codex PR 1 r2 test: the command's environment equals a start with no box).
    args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', ENCODED],
    env: { ...boxEnv, SANAD_JOB_FILE: file, SANAD_JOB_ARGS: words, SANAD_JOB_KEEP: JSON.stringify(keep) },
  };
}

// 2026-12-18 (owner): a command that names bash finds Git's own bash first, never the WSL launcher (git-bash.mjs bashFirst,
// which throws its one line when there is none); every other command keeps the caller's options as they are.
function withGitBash(what, options) {
  const given = options.env || process.env, { argv, env } = bashFirst(what, given);
  return { argv, options: env === given ? options : { ...options, env } };
}

/** spawnCommand(argv, options) inside a job box on Windows (jobLaunch); as before elsewhere. `windowsVerbatimArguments`:
 *  argv is a program and a command line already quoted for it (cmd.exe /d /s /c "..."), started as given. */
export function spawnInJob(words, given = {}) {
  const { argv, options } = withGitBash({ argv: words }, given);
  const box = jobLaunch({ argv }, options);
  if (!box) return spawnCommand(argv, options);
  const { windowsVerbatimArguments, shell, ...rest } = options;
  return spawn(box.file, box.args, { ...rest, env: box.env, shell: false, windowsHide: true });
}

/** spawn(line, { shell: true, ...options }) inside a job box on Windows (jobLaunch); as before elsewhere. */
export function spawnLineInJob(line, given = {}) {
  const { options } = withGitBash({ line }, given);
  const box = jobLaunch({ line }, options);
  if (!box) return spawn(line, { ...options, shell: true });
  const { shell, ...rest } = options;
  return spawn(box.file, box.args, { ...rest, env: box.env, shell: false, windowsHide: true });
}
