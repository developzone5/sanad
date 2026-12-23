// one-build.mjs — one build for all .NET breaks of a red proof (red-proof.mjs runParallel uses it, in its kept copies only).
//
// 2026-12-22 (owner, 1.6.5 item T): "Nearly all the time is rebuilding the project once per break ... put all breaks into
// one build, each behind a switch, build once, then run each break from the ready build with its number in an environment
// variable." one-build.cs puts the breaks into the files; this file picks what may go there and runs that tool.
//
// The switch is SANAD_BREAK=<number>, read once when the product code first asks for it. A process a test starts inherits
// it, so the break is on there too, as it is when that process runs code built with the break. A process started without
// the environment runs the original code. 2026-12-23 (such a process failed a test that compares it with the source, and the
// break got the credit): a caught break counts only when a run says that this very break ran (breakRan) and no process ran
// the switched code without the switch (lostSwitch: it leaves a file beside its dll). Else the break gets its own build.
//
// 2026-12-22 (owner, 1.6.5 item T): "Build the switched code in one copy only. Then copy its ready output ... to the other
// copies". takeOutput does that before any run of the switched code, so no run's own files go along. Each run of a break
// says which files it loaded (SANAD_BREAK_SEEN, ranOwnFiles); one that does not show its own copy's files never counts.
//
// The tool is built once per PC and SDK, by the compiler inside that SDK (no package, no network), into Sanad's state
// folder, and checked against the hash in its name before each use, as the job box of win-job.mjs is.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const SWITCH = 'SANAD_BREAK', SEEN = 'SANAD_BREAK_SEEN';
const RAN = '.ran', LOST = 'SANAD_BREAK.lost';
const SOURCE = fileURLToPath(new URL('./one-build.cs', import.meta.url));
// With `mark`, one-build.cs numbers a broken body's lines from id * MARK; #line takes no number above 16,707,565.
const MARK = 100000, MOST = 160;
const TOOL_NAME = /^one-build-([0-9a-f]{16})-([0-9a-f]{64})\.dll$/;
// What the tool is compiled against, all part of the runtime the SDK itself runs on.
const REFERENCES = ['System.Private.CoreLib', 'System.Runtime', 'System.Runtime.Loader', 'System.Collections', 'System.Collections.Concurrent', 'System.Collections.Immutable', 'System.Linq', 'System.Memory',
  'System.Reflection.Metadata', 'System.Security.Cryptography', 'System.Text.Json', 'System.Threading.Tasks.Parallel'];
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** Why `command` is not the plain `dotnet test` this can build once, or ''. Such a command runs as before. */
export function notPlain(command) {
  if (command[1] !== 'test') return 'the command is not `dotnet test`';
  const dash = command.indexOf('--', 2);
  const words = command.slice(2, dash < 0 ? command.length : dash).map(String);
  const odd = words.find((w) => /^(?:--no-build|-f|--framework|-o|--output|--artifacts-path|-t|--list-tests)(?:[=:]|$)/i.test(w)
    || /TargetFramework|OutDir|OutputPath|ArtifactsPath/i.test(w) || /\.(?:dll|exe)$/i.test(w));
  return odd ? `the command says ${odd}` : '';
}
/** The same command on the ready build. */
export const onReadyBuild = (command) => [...command.slice(0, 2), '--no-build', ...command.slice(2)];

/**
 * The tests of a run, each with its assembly, class, name and outcome, from the .trx reports in `dir`: two runs of the same tests
 * give the same text. 2026-12-22: the runner's totals were compared, and two other tests that passed looked like the same two.
 * 2026-12-23: the same name in another test assembly looked like the same test. The assembly is named by its place inside the
 * kept copy it ran in. '' when a report does not name every test it counts in full, or there is none.
 */
export function testsRan(dir) {
  const rows = [];
  try {
    for (const f of fs.readdirSync(dir).filter((n) => /\.trx$/i.test(n))) {
      const text = fs.readFileSync(path.join(dir, f), 'utf8');
      const tags = (name) => text.match(new RegExp(`<${name}\\b(?:[^>"]|"[^"]*")*>`, 'g')) || [];
      const value = (tag, name) => (new RegExp(`\\s${name}="([^"]*)"`).exec(tag) || [])[1] || '';
      const inCopy = (file) => (/^.*\/red-proof-copies\/[^/]+\/\d+\/(.+)$/.exec(file.replaceAll('\\', '/')) || [])[1] || '';
      const methods = new Map([...text.matchAll(/<UnitTest\b((?:[^>"]|"[^"]*")*)>([\s\S]*?)<\/UnitTest>/g)].map((m) => {
        const tag = (/<TestMethod\b(?:[^>"]|"[^"]*")*>/.exec(m[2]) || [''])[0];
        return [value(m[1], 'id'), [inCopy(value(tag, 'codeBase')), value(tag, 'className')]];
      }));
      const found = tags('UnitTestResult').map((t) => [...(methods.get(value(t, 'testId')) || ['']), value(t, 'testName'), value(t, 'outcome')]);
      if (found.some((r) => r.some((x) => !x)) || String(found.length) !== value(tags('Counters')[0] || '', 'total')) return '';
      rows.push(...found.map((r) => r.join(' ')));
    }
  } catch { return ''; }
  return rows.sort().join('\n');
}

/** The breaks a marked build failed on ({ ids }), and the first error line that names none ({ other }). */
export function faults(output) {
  const ids = new Set();
  let other = '';
  for (const m of String(output).matchAll(/^.*?\((\d+),\d+\)\s*:\s*error\s+\w+\s*:.*$/gm)) {
    const id = Math.floor(Number(m[1]) / MARK);
    if (id) ids.add(id); else other ||= m[0].trim();
  }
  return { ids, other };
}

/** The one C# project whose folder holds `file` (repository paths), or '' when that is not certain. */
export function projectOf(top, file) {
  for (let dir = path.posix.dirname(file); ; dir = path.posix.dirname(dir)) {
    let names = [];
    try { names = fs.readdirSync(path.join(top, dir)).filter((n) => /\.\w+proj$/i.test(n)); } catch { return ''; }
    if (names.length) return names.length === 1 && /\.csproj$/i.test(names[0]) ? path.posix.join(dir, names[0]) : '';
    if (dir === '.' || dir === '/') return '';
  }
}

/** Why no project here may be built once: one that builds for several targets, or for .NET Framework; else ''. */
export function oddProject(top, files) {
  for (const f of files) {
    let text = '';
    try { text = fs.readFileSync(path.join(top, f), 'utf8'); } catch { continue; }
    if (/<TargetFrameworks\b/i.test(text)) return `${f} builds for several targets`;
    // net48, not net10.0: the names of .NET Framework have no dot.
    if (/<TargetFrameworkVersion\b|<TargetFramework\b[^>]*>\s*net[1-4]\d+\s*</i.test(text)) return `${f} is a .NET Framework project`;
  }
  return '';
}

/**
 * The breaks that may go behind a switch: { ok: [{ id, i, file, project, text, broken }], own: Map(i -> why) }.
 * `items`: [{ i, file, broken(text) }], where broken() is red-proof.mjs's own applyBreak, so the place is exactly its place.
 */
export function pickBreaks(top, items) {
  const ok = [], own = new Map();
  for (const { i, file, broken } of items) {
    const buf = /\.cs$/i.test(file) ? fs.readFileSync(path.join(top, file)) : null;
    const text = buf ? buf.toString('utf8') : '', project = buf ? projectOf(top, file) : '';
    const next = buf ? broken(text) : null;
    const why = !buf ? 'it is not in a C# file' : !Buffer.from(text, 'utf8').equals(buf) ? 'its file is not UTF-8 text'
      : !project ? 'the one project its file belongs to is not certain' : next === null ? 'it changes nothing there'
        : ok.length >= MOST || text.split('\n').length >= MARK || next.split('\n').length >= MARK ? 'there are too many breaks or lines' : '';
    if (why) own.set(i, why); else ok.push({ id: ok.length + 1, i, file, project, text, broken: next });
  }
  return { ok, own };
}

const ask = (dotnet, args, { cwd, env, timeout = 60000 }) => {
  // One heap: the SDK's own settings ask for one per core, for the compiler server.
  const r = spawnSync(dotnet, args, { cwd, env: { ...env, DOTNET_gcServer: '0', DOTNET_NOLOGO: '1' }, encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 64 * 1024 * 1024 });
  if (!r.error && r.status === 0) return String(r.stdout).trim();
  const said = `${r.stdout || ''}\n${r.stderr || ''}`.trim().split(/\r?\n/);
  throw new Error(`\`dotnet ${path.basename(String(args[0]))}\` failed (${r.error ? r.error.message : said.find((l) => /\berror\b/i.test(l)) || said.pop() || 'exit ' + r.status})`.slice(0, 300));
};

/** The SDK a build in `cwd` uses (its global.json counts): { version, folder }. */
export function sdkIn(dotnet, { cwd, env }) {
  const version = ask(dotnet, ['--version'], { cwd, env }).split(/\r?\n/).pop().trim();
  const row = ask(dotnet, ['--list-sdks'], { cwd, env }).split(/\r?\n/).map((l) => /^(\S+) \[(.+)\]\s*$/.exec(l)).find((m) => m && m[1] === version);
  const folder = row ? path.join(row[2], version) : '';
  if (!folder || !fs.existsSync(path.join(folder, 'Roslyn', 'bincore', 'csc.dll'))) throw new Error(`the compiler of SDK ${version.slice(0, 40)} was not found`);
  return { version, folder };
}

const stateDir = () => {
  let home = '';
  try { home = os.userInfo().homedir; } catch { home = os.homedir(); }
  return path.resolve(process.env.SANAD_STATE_DIR || path.join(home, '.claude', 'state'), 'one-build');
};

/** The built tool of this source and SDK. A file that does not match the hash in its name is never run: it is built again. */
export function builtTool(dotnet, sdk, { cwd, env, dir = stateDir(), source = SOURCE }) {
  const roslyn = path.join(sdk.folder, 'Roslyn', 'bincore');
  const id = sha256([fs.readFileSync(source, 'utf8'), sdk.version, sdk.folder].join('\0')).slice(0, 16);
  fs.mkdirSync(dir, { recursive: true });
  for (const name of fs.readdirSync(dir)) {
    const m = TOOL_NAME.exec(name), file = path.join(dir, name);
    if (!m || m[1] !== id) continue;
    if (sha256(fs.readFileSync(file)) === m[2]) return file;
    fs.rmSync(file, { force: true });
  }
  const { framework } = JSON.parse(fs.readFileSync(path.join(roslyn, 'csc.runtimeconfig.json'), 'utf8')).runtimeOptions;
  const runtime = path.join(sdk.folder, '..', '..', 'shared', framework.name, framework.version);
  // Always the same file name, in a folder of its own: the name is part of what the compiler writes.
  const work = path.join(dir, `build-${process.pid}-${randomBytes(4).toString('hex')}`), made = path.join(work, 'one-build.dll');
  fs.mkdirSync(work);
  try {
    ask(dotnet, ['exec', path.join(roslyn, 'csc.dll'), '-nologo', '-noconfig', '-nostdlib+', '-deterministic+', '-optimize+', '-target:exe', `-out:${made}`,
      ...REFERENCES.map((r) => `-r:${path.join(runtime, r + '.dll')}`), ...['Microsoft.CodeAnalysis', 'Microsoft.CodeAnalysis.CSharp'].map((r) => `-r:${path.join(roslyn, r + '.dll')}`), source], { cwd, env, timeout: 120000 });
    const hash = sha256(fs.readFileSync(made)), file = path.join(dir, `one-build-${id}-${hash}.dll`);
    try { fs.renameSync(made, file); } catch (e) { if (!fs.existsSync(file)) throw e; }
    if (sha256(fs.readFileSync(file)) !== hash) throw new Error('the built tool changed as it was saved');
    return file;
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
}

const helperOf = (project) => `SanadBreak_${sha256(project).slice(0, 12)}`;
const helperCode = (name) => `// <auto-generated/>
#pragma warning disable
internal static class ${name}
{
    static string to;
    static int told;
    static readonly int On = Read();
    internal static bool Is(int id)
    {
        if (On != id) return false;
        if (told == 0 && global::System.Threading.Interlocked.Exchange(ref told, 1) == 0) Say(to, global::System.Guid.NewGuid() + "${RAN}", "");
        return true;
    }
    static void Say(string folder, string file, string text)
    {
        try { if (!string.IsNullOrEmpty(folder)) global::System.IO.File.WriteAllText(global::System.IO.Path.Combine(folder, file), text); }
        catch { }
    }
    static int Read()
    {
        var on = global::System.Environment.GetEnvironmentVariable("${SWITCH}");
        try
        {
            var mine = typeof(${name}).Assembly.Location;
            if (on == null) Say(global::System.IO.Path.GetDirectoryName(mine), "${LOST}", "");
            to = global::System.Environment.GetEnvironmentVariable("${SEEN}");
            var files = mine;
            foreach (var a in global::System.AppDomain.CurrentDomain.GetAssemblies()) if (!a.IsDynamic) files += "\\n" + a.Location;
            Say(to, global::System.Guid.NewGuid().ToString(), files);
        }
        catch { }
        return int.TryParse(on, out var n) ? n : 0;
    }
}
`;

/**
 * What one build of the breaks needs from the machine, looked up once: { tool(input), langs }. It throws with the reason when
 * the SDK, its compiler or a project's C# version cannot be read; then every break runs as before.
 */
export function prepare(dotnet, top, ok, { cwd, env }) {
  const sdk = sdkIn(dotnet, { cwd, env });
  const roslyn = path.join(sdk.folder, 'Roslyn', 'bincore');
  const built = builtTool(dotnet, sdk, { cwd, env });
  const langs = new Map([...new Set(ok.map((b) => b.project))].map((p) => [p, ask(dotnet, ['msbuild', path.join(top, p), '-nologo', '-getProperty:LangVersion'], { cwd, env })]));
  return { langs, tool(input) {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-one-build-'));
    const from = path.join(work, 'in.json'), to = path.join(work, 'out.json');
    try {
      fs.writeFileSync(from, JSON.stringify(input));
      ask(dotnet, ['exec', '--runtimeconfig', path.join(roslyn, 'csc.runtimeconfig.json'), built, roslyn, from, to], { cwd, env, timeout: 120000 });
      return JSON.parse(fs.readFileSync(to, 'utf8'));
    } finally { fs.rmSync(work, { recursive: true, force: true }); }
  } };
}

/** The files of one build: { files: [{ file, text }] with each project's helper, own: { id: why } }. */
export function switched({ tool, langs }, ok, { mark = false } = {}) {
  const files = [...new Set(ok.map((b) => b.file))].map((file) => {
    const mine = ok.filter((b) => b.file === file);
    return { file, lang: langs.get(mine[0].project), helper: helperOf(mine[0].project), text: mine[0].text, breaks: mine.map((b) => ({ id: b.id, text: b.broken })) };
  });
  const made = tool({ mark, files });
  const projects = new Set(made.files.map((f) => ok.find((b) => b.file === f.file).project));
  const helpers = [...projects].map((p) => ({ file: path.posix.join(path.posix.dirname(p), helperOf(p) + '.cs'), text: helperCode(helperOf(p)) }));
  return { files: [...made.files, ...helpers], own: made.own };
}

const filesIn = (dir, want) => { try { return fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => want.test(f)).sort(); } catch { return []; } };

/** The output folders of the projects whose files (repository paths) are given. */
export const outputFolders = (projects) => [...new Set(projects.map((p) => path.posix.join(path.posix.dirname(p), 'bin')))];

/** Deletes them in `copy`: its next build then makes every file there again, from its own obj folder. */
export function dropOutput(copy, folders) {
  for (const f of folders) fs.rmSync(path.join(copy, f), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

/**
 * Takes the output of the build in `lead` to `copies`, all kept copies of one proof (…/<key>/<number>), as files of their own
 * (never links). Returns { files, why: Map(copy -> why it builds for itself, '' when it has the output), source: a file of the
 * output that holds C# source, or '' }.
 */
export function takeOutput(tool, lead, copies, folders) {
  const why = new Map();
  const all = (text) => { for (const c of copies) if (!why.get(c)) why.set(c, text); };
  // The build's own list of what it wrote: with a file outside the folders taken here, a copy would miss it.
  // 2026-12-23: that list may name the copy by its real path while `lead` is the temp folder's short name (C:\Users\RUNNER~1)
  // or a link to it. Every file then read as outside, and each copy built for itself: both spellings are this copy.
  const tops = [...new Set([lead, fs.realpathSync.native(lead)])];
  const inside = folders.flatMap((f) => [f, path.posix.join(path.posix.dirname(f), 'obj')]).flatMap((f) => tops.map((top) => path.join(top, f) + path.sep));
  const same = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const lists = folders.flatMap((f) => { const obj = path.join(lead, path.dirname(f), 'obj'); return filesIn(obj, /\.FileListAbsolute\.txt$/).map((n) => path.join(obj, n)); });
  const outside = lists.flatMap((l) => fs.readFileSync(l, 'utf8').split(/\r?\n/)).filter(Boolean).find((f) => !inside.some((d) => same(path.normalize(f)).startsWith(same(d))));
  for (const c of copies) {
    // The package settings a run reads from obj, which stays the copy's own.
    const settings = (top) => folders.map((f) => { const obj = path.join(top, path.dirname(f), 'obj'); return filesIn(obj, /^[^\\/]*\.nuget\.g\.(?:props|targets)$/).map((n) => n + '\0' + fs.readFileSync(path.join(obj, n), 'utf8')).join('\0'); }).join('\0\0');
    why.set(c, path.dirname(c) !== path.dirname(lead) || path.basename(c).length !== path.basename(lead).length ? 'its folder name has another length'
      : settings(c) !== settings(lead) ? 'its packages are not those of the first copy' : '');
  }
  if (!lists.length) all('the build left no list of its files');
  else if (outside) all(`the build writes files outside the bin folders (${outside})`);
  const to = copies.filter((c) => !why.get(c));
  for (const c of to) dropOutput(c, folders);
  const made = tool({ move: { from: lead, key: path.basename(path.dirname(lead)), slot: path.basename(lead), folders, to: to.map((c) => ({ root: c, slot: path.basename(c) })) } });
  // A move that stopped halfway leaves nothing behind: each copy's own build then makes every file.
  if (made.why) { all(made.why); for (const c of to) dropOutput(c, folders); }
  return { files: made.files, why, source: made.source || '' };
}

/**
 * Did the run in `copy` that wrote its notes into `seen` load its own files: each process that asked for its break had the
 * switched code from this copy and nothing from another copy of the proof? False too when no process asked.
 */
export function ranOwnFiles(seen, copy) {
  const place = (f) => { const p = f.replaceAll('\\', '/').toLowerCase(), at = p.lastIndexOf(`/${path.basename(path.dirname(copy)).toLowerCase()}/`); return at < 0 ? null : p.slice(at + 1).split('/')[1]; };
  const mine = path.basename(copy);
  const notes = fs.readdirSync(seen).filter((f) => !f.endsWith(RAN)).map((f) => fs.readFileSync(path.join(seen, f), 'utf8').split('\n').map(place));
  return notes.length > 0 && notes.every((n) => n[0] === mine && n.every((p) => p === null || p === mine));
}

/** Did the run that wrote its notes into `seen` enter the code of its own break at least once? */
export const breakRan = (seen) => fs.readdirSync(seen).some((f) => f.endsWith(RAN));

/** Did a process run the switched code of `copy` without the switch since the last call? Its mark is deleted. */
export function lostSwitch(copy, folders) {
  const marks = folders.flatMap((f) => filesIn(path.join(copy, f), /\.lost$/).filter((n) => path.basename(n) === LOST).map((n) => path.join(copy, f, n)));
  for (const m of marks) fs.rmSync(m, { force: true, maxRetries: 5, retryDelay: 200 });
  return marks.length > 0;
}
