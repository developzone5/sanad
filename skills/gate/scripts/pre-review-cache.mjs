// pre-review-cache.mjs — pre-review remembers each check that passed on the exact same code, and does not run it again.
//
// 2026-11-16 (timed small test on release 6): "checks before review" took 13 of 25 working minutes. After every
// fix, pre-review runs twice (before the proof and after it), and each run checked lint and types again on the
// test machine (about 30 s each) and the size, the commits and the project check, though nothing had changed in
// between. A check that PASSED is kept with a key of everything its answer depends on:
//   - the check itself: its name, command, arguments and folder;
//   - the code: the commit (HEAD) and the tree of the working folder, uncommitted and untracked files included;
//   - the base commit the change is compared with;
//   - the content of every file named in its arguments (the notes files, the scripts, the tools), except the
//     type checker's own build-info file, which it rewrites on every run. Notes folders live in the temp folder
//     too, so a file there counts like any other.
// The same key on a later run reads the kept answer instead of running the check. A failed check is never kept.
// Checks that read state outside these inputs are never kept: the test asserts check (the proof record), the
// one-job check (the user's answer in git config), the places and siblings checks (cheap, and the places check
// rewrites its own list).
//
// 2026-11-19: the commit (HEAD) was in every key, so committing a checked tree ran lint and types again on the
// very same files. Now a pass is kept by the tree, not by the commit:
//   - HEAD stays only in the key of the commits check (a reworded message is a new answer there);
//   - the whole tree, the base and the merge base stay in every key, and keys are not narrowed per check;
//   - what the tree does not hold joins every key: the Node version that runs the check, the package's lock
//     file, and the version of each tool the check runs from node_modules (an upgrade there changes no tracked
//     file, and must not read an old pass).
// 2026-12-23 (owner, 1.6.6: "a teammate's merge must not repeat passed checks"): the tip of the base branch was in every
// key and in both whole-run records, so one merge into the base ran every check again on the same code. The merge base
// stands for the base now; this wins over the 2026-11-19 line on the base above. The tip stays only for the project's own
// check (`mechanical`, a script that is handed the base's name) and for every build (readsTip): Sanad cannot see what they
// ask git. Every check of Sanad's own compares with the merge base.
// A check that runs right now has a marker file per key (claim / release). A second run with the same key waits
// for the first and reads its answer; it never starts the same lint or type check twice.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { ticketTextOf } from './check-commits.mjs';

export const NEVER = new Set(['test asserts', 'one job', 'places', 'siblings']);
const KEEP = 200;

const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');
function git(cwd, args, env) {
  try { return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'], env: env ? { ...process.env, ...env } : process.env }).trim(); }
  catch { return ''; }
}

// The working folder as one tree id: HEAD's files plus every uncommitted and untracked (not ignored) change,
// written through a copy of the index, so the real index is never touched and unchanged files are not hashed again.
export function workTree(repo) {
  const real = git(repo, ['rev-parse', '--path-format=absolute', '--git-path', 'index']);
  const tmp = path.join(os.tmpdir(), `sanad-pre-review-index-${process.pid}-${Date.now()}`);
  try {
    // 2026-12-11: the copy keeps the index's own time. Git re-reads a file changed in the same second as the index was
    // written only when the index file shows that time; Linux gives a copy a new time, so a same-size edit went unseen.
    if (real && fs.existsSync(real)) { fs.copyFileSync(real, tmp); const t = fs.statSync(real); fs.utimesSync(tmp, t.atime, t.mtime); }
    const env = { GIT_INDEX_FILE: tmp };
    if (!real || !fs.existsSync(real)) git(repo, ['read-tree', 'HEAD'], env);
    git(repo, ['add', '-A'], env);
    return git(repo, ['write-tree'], env);
  } finally { try { fs.rmSync(tmp, { force: true }); } catch { /* gone */ } }
}

// What every check of this run shares: the code and the base. Empty fields: no key at all (nothing is kept or read).
export function runIdentity(repo, base) {
  return { head: git(repo, ['rev-parse', 'HEAD']), tree: workTree(repo), base: git(repo, ['rev-parse', base]), mergeBase: git(repo, ['merge-base', base, 'HEAD']) };
}

// The one check whose answer depends on the commit itself (its message, how many commits there are).
export const HEAD_CHECKS = new Set(['commits']);

// The version of the Node that runs a check: this one, or the one the command names (asked once per command).
// '' for a command that is not Node (ssh, dotnet): its own arguments and the tree are its key.
const nodeVersions = new Map();
export function nodeVersionOf(cmd) {
  if (!cmd || cmd === process.execPath) return process.version;
  if (!/(?:^|[\\/])node(?:\.exe)?$/i.test(String(cmd))) return '';
  if (!nodeVersions.has(cmd)) {
    let v = '';
    try { v = execFileSync(cmd, ['--version'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); } catch { v = 'unknown'; }
    nodeVersions.set(cmd, v);
  }
  return nodeVersions.get(cmd);
}

// The lock file of the package a check runs in: the nearest one at or above its folder, up to the repository's
// top. It is hashed by itself, because a project may keep it out of git.
const LOCKS = ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml'];
export function lockFileOf(cwd) {
  let dir = path.resolve(cwd || '.');
  for (let i = 0; i < 40; i++) {
    for (const name of LOCKS) {
      const file = path.join(dir, name);
      try { if (fs.statSync(file).isFile()) return { [name]: sha(fs.readFileSync(file)) }; } catch { /* not here */ }
    }
    const up = path.dirname(dir);
    if (up === dir || fs.existsSync(path.join(dir, '.git'))) break;
    dir = up;
  }
  return {};
}

// The version of each tool a check runs from node_modules (its own package.json), by package name.
export function toolVersions(args = []) {
  const out = {};
  for (const a of args) {
    if (typeof a !== 'string' || a.length > 1000) continue;
    const m = /^(.*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+)[\\/]/.exec(a);
    if (!m) continue;
    try { const json = JSON.parse(fs.readFileSync(path.join(m[1], 'package.json'), 'utf8')); out[String(json.name || path.basename(m[1]))] = String(json.version || ''); } catch { /* no package.json: the file's own content is in the key */ }
  }
  return out;
}

// The content of each argument that is a file, so a changed notes file or tool means another key.
function argFiles(args = []) {
  const out = {};
  for (const a of args) {
    // 2026-12-16 (Codex re-check PR 113, family 23): any path a system allows (32767 characters on Windows), so a long
    // notes path still keys its file and the split beside it.
    if (typeof a !== 'string' || a.length > 32767 || /[\r\n]/.test(a)) continue;
    let st;
    try { st = fs.statSync(a); } catch { continue; }
    if (!st.isFile() || /\.tsbuildinfo$/i.test(a)) continue;
    try { out[path.resolve(a)] = sha(fs.readFileSync(a)); } catch { continue; }
    // 2026-12-16 (Codex review PR 113, family 23, round 2): the saved split beside a file decides its set-aside lines, so a
    // split.json saved, changed or deleted after a run is another key.
    const split = path.join(path.dirname(path.resolve(a)), 'split.json');
    try { out[split] = sha(fs.readFileSync(split)); } catch (e) { if (!e || e.code !== 'ENOENT') out[split] = 'unreadable'; }
  }
  return out;
}

// 2026-12-07 (owner, speed part 1, task 3: "a fix round runs only the checks its change can affect"): a lint, types or
// format check reads the files of one stack. Its key holds the tree without the files that check can never read (a C#
// file for a JS check, a page file for a .NET check), so a fix on the page keeps the server's format pass and the other
// way round. Only files are dropped, by their kind, never folders: a JSON, config or other shared file stays in every key,
// as any file a tool might read through its config (review, 2026-12-07: a web tsconfig that reads a JSON file in the
// server folder). The build and every other check keep the whole tree. `stack`: 'js' or 'dotnet' (planChecks).
// 2026-12-23 (1.6.6): the files are listed from the repository's top (--full-tree). Asked from a check's own folder, git
// listed that folder alone, so a shared file outside it (a root tsconfig) was in no narrowed key.
const NEVER_READ = {
  js: /\.(?:cs|csx|vb|fs|fsx|csproj|vbproj|fsproj|sln|slnx|props|targets|cshtml|razor|resx|ruleset)$/i,
  dotnet: /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|vue|svelte|css|scss|sass|less|html?|svg|png|jpe?g|gif|webp|ico|woff2?)$/i,
};
export function stackTree(tree, cwd, stack) {
  const drop = NEVER_READ[stack];
  if (!drop || !tree) return tree;
  const all = (git(cwd, ['ls-tree', '-r', '-z', '--full-tree', tree]) || '').split('\0').filter(Boolean);
  if (!all.length) return tree;
  const kept = all.filter((entry) => !drop.test(entry.slice(entry.indexOf('\t') + 1)));
  return kept.length === all.length ? tree : `stack:${stack}:${sha(kept.join('\0'))}`;
}

// The checks that may read the tip of the base branch: the project's own check and every build (1.6.6, above).
const readsTip = (name) => name === 'mechanical' || /^build /.test(name);

// `ident.node`: tests only (in place of the real Node version). With no merge base the tip stands for the base, as before.
export function checkKey(check, ident) {
  if (!ident || !ident.head || !ident.tree || !ident.base || NEVER.has(check.name) || check.notRun) return '';
  const { head, node, tree, base, mergeBase } = ident;
  const code = { tree: check.stack ? stackTree(tree, check.cwd || '.', check.stack) : tree, mergeBase, ...(!mergeBase || readsTip(check.name) ? { base } : {}) };
  return sha(JSON.stringify({
    name: check.name, cmd: check.cmd, args: check.args, cwd: path.resolve(check.cwd || '.').toLowerCase(), ...code,
    ...(HEAD_CHECKS.has(check.name) ? { head } : {}),
    node: node || nodeVersionOf(check.cmd), lock: lockFileOf(check.cwd), tools: toolVersions(check.args), files: argFiles(check.args),
  }));
}

export function cacheFile() {
  return path.join(process.env.SANAD_STATE_DIR || path.join(os.homedir(), '.claude', 'state'), 'pre-review-cache.json');
}

// 2026-11-23 (owner, one proof per round): a whole `pre-review --before-proof` run (every part) and its answer, by the
// work tree it ran on, so the printed steps offer the proof only after those checks passed on this very code. Run 3 of
// the small task started the proof beside them, and the fixes they asked for voided two proofs. The step printer reads
// it (sanad.mjs); no guard does.
function beforeProofFile(repo) {
  let top = git(repo, ['rev-parse', '--show-toplevel']) || path.resolve(repo);
  try { top = fs.realpathSync.native(top); } catch { /* keep git's answer */ }
  return path.join(path.dirname(cacheFile()), 'before-proof', sha(path.resolve(top).replace(/\\/g, '/').toLowerCase()).slice(0, 16) + '.json');
}
// The task's list files the checks read, as one id: each file by its name, with its text (attack, 2026-11-23: a break
// list changed after the pass, in the notes folder outside the repository, and the old pass still matched). A file
// that is not there counts as empty.
// 2026-12-16 (Codex review PR 113, family 23): split.json too, so a split changed or deleted runs the checks again.
export const BEFORE_PROOF_FILES = ['lines.md', 'check.md', 'places.md', 'siblings.md', 'breaks.json', 'task.json', 'split.json'];
// Each file's name and hash, read once (re-check 2: two reads at the end let an edit between them get the pass).
// 2026-12-12 (Codex review PR 109 F27, re-check): the saved whole run (rememberFullRun) still counted after the task's
// ticket text gained an ID, so "ready" took a commits check that never asked for it. The ticket text is not one of these
// files (ticket-text.md, ticket.md or the file task.json names, read by check-commits.mjs ticketTextOf), so with task.json
// in the list its ticket text joins as one more part, '(ticket text)'. Every writer and reader of a record builds its
// inputs here, so a changed ticket text matches no record made before it, as the commits check's own kept pass already does.
export const TICKET_PART = '(ticket text)';
export function notesParts(paths) {
  const list = (paths || []).filter(Boolean);
  const parts = list.map((p) => {
    let text = '', there = true;
    try { text = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n'); } catch (e) { there = Boolean(e) && e.code !== 'ENOENT'; }
    // 2026-12-16 (Codex re-check PR 113, family 23): a split.json that is there, even empty or unreadable, is never the id
    // of no split.
    return [path.basename(p), sha(path.basename(p) === 'split.json' && there ? `there\n${text}` : text)];
  });
  const task = list.find((p) => path.basename(p) === 'task.json');
  if (task) {
    let text = '';
    try { text = ticketTextOf(path.dirname(task)).text.replace(/\r\n/g, '\n'); } catch { /* unreadable: empty */ }
    parts.push([TICKET_PART, sha(text)]);
  }
  return parts;
}
export function inputsOf(parts) { return sha(JSON.stringify([...parts].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)))); }
export function notesInputs(paths) { return inputsOf(notesParts(paths)); }
// The pass is for one commit too (re-check 3, 2026-11-23: the commits check reads the commit message, and an amended
// message kept the pass of the files alone). `head`: the commit the run began on; HEAD now by default.
// And for one base (re-check 4, 2026-11-23: checks run against another base were taken for the task's): `base` is the
// ref the checks compared with, kept as the commit it named then.
// 2026-12-23 (owner, 1.6.6): kept as the merge base of that ref and `head`, so a merge into the base voids no pass on the
// same code. The tip joins it only when the project names its own check or a build (readsTip). No merge base: the tip.
// `builds`: the build setting the run ran with (a whole run's record holds it; a setting changed since is judged there).
function baseRev(repo, base, head, builds = buildSetting(repo)) {
  const tip = base ? git(repo, ['rev-parse', '--verify', '--quiet', String(base) + '^{commit}']) : '';
  const from = tip && head ? git(repo, ['merge-base', tip, head]) : '';
  if (!from) return tip;
  return builds || git(repo, ['config', '--get', 'sanad.mechanical']) ? `${from} tip ${tip}` : from;
}
export function rememberBeforeProof(repo, tree, ok, inputs = '', head = git(repo, ['rev-parse', 'HEAD']), base = '') {
  if (!tree) return;
  const file = beforeProofFile(repo);
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify({ tree, head: String(head || ''), base: baseRev(repo, base, head), inputs, ok: ok === true, at: new Date().toISOString() })); } catch { /* not kept: the step stays due */ }
}
/** True when the last whole before-proof run passed on `tree` (the work tree now, by default), HEAD and `base`, with these list files. */
export function beforeProofPassed(repo, tree = workTree(repo), inputs = '', base = '') {
  try {
    const r = JSON.parse(fs.readFileSync(beforeProofFile(repo), 'utf8'));
    const head = git(repo, ['rev-parse', 'HEAD']);
    return Boolean(tree) && Boolean(head) && r.ok === true && r.tree === tree && r.head === head && String(r.base || '') === baseRev(repo, base, head) && String(r.inputs || '') === String(inputs || '');
  } catch { return false; }
}
// 2026-11-28 (owner, batch b task 1): a whole `pre-review` run (no --before-proof, no --part, with --notes) that passed,
// by the tree, HEAD, base and list files it ran on. "ready" counts the ticket lines and places as checked only on this
// record, and only when the session shows the run that wrote it (trusted.mjs seenRecord: the run prints its line).
function fullRunFile(repo) { const f = beforeProofFile(repo); return path.join(path.dirname(path.dirname(f)), 'pre-review-full', path.basename(f)); }
// 2026-12-13 (Codex re-check r2, PR 111 F1): a run given a relative --notes, or a run for another folder with the same list
// files, counted for this task. The owner's rule: "a result counts only when its record names this task's own notes folder
// by full path". The record now holds the full path the run was given (`notes`, '' when the run had no full path), its id
// covers it (trusted.mjs recordId), and fullRunFits counts it only for that same folder.
/** A notes folder as compared: its full path, forward slashes, case folded where the OS folds it; '' when not a full path. */
export function notesKey(p) {
  if (typeof p !== 'string' || !p || !path.isAbsolute(p)) return '';
  const r = path.resolve(p).replace(/\\/g, '/').replace(/(?<=.)\/+$/, '');
  return process.platform === 'win32' || process.platform === 'darwin' ? r.toLowerCase() : r;
}
/** Whether the saved record names the notes folder `notes` by its full path. */
export function fullRunNotesFit(record, notes) {
  const own = notesKey(notes);
  return Boolean(own) && Boolean(record) && notesKey(record.notes) === own;
}
/** Saves a passed whole run and returns the record (null when nothing was saved). `notes`: the full path of the notes
 *  folder the run was given; anything else is kept as '' (the record then counts for no task). */
export function rememberFullRun(repo, { tree, head, base, inputs, notes = '' }) {
  if (!tree || !head) return null;
  // 2026-12-07 (speed part 3, Codex review): the build setting the run ran with, so the gate can tell a run before it.
  const record = { kind: 'pre-review', tree, head: String(head), base: baseRev(repo, base, head), inputs: String(inputs || ''), ok: true, builds: buildSetting(repo), notes: notesKey(notes) ? path.resolve(notes).replace(/\\/g, '/') : '' };
  const file = fullRunFile(repo);
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify({ ...record, at: new Date().toISOString() })); return record; } catch { return null; }
}
// 2026-12-08 (owner, last fix part 2, C9; test 11): the timer booked the checks' minutes as code. Each pre-review run,
// passed or failed, leaves <state>/pre-review-runs/<start ms>-<pid>.json: { top, startedAt, endedAt, ok }. The timer
// report books that stretch as "checks before review" (sanad-timer.mjs loopStretches). Records older than 7 days go.
export function runTimesDir() { return path.join(process.env.SANAD_STATE_DIR || path.join(os.homedir(), '.claude', 'state'), 'pre-review-runs'); }
/** Writes one run's times; never throws (the run's own result stands). */
// 2026-12-16 (owner, family 54): `placed`, where the run went and why (place-run.mjs), kept when given.
export function rememberRunTime(top, startedAt, ok, now = new Date(), placed = '') {
  try {
    const dir = runTimesDir();
    fs.mkdirSync(dir, { recursive: true });
    const start = new Date(startedAt);
    fs.writeFileSync(path.join(dir, `${start.getTime()}-${process.pid}.json`), JSON.stringify({ v: 1, top: String(top || ''), startedAt: start.toISOString(), endedAt: now.toISOString(), ok: ok === true, ...(placed ? { placed: String(placed) } : {}) }) + '\n');
    const old = now.getTime() - 7 * 24 * 3600 * 1000;
    for (const n of fs.readdirSync(dir)) { const m = /^(\d+)-\d+\.json$/.exec(n); if (m && Number(m[1]) < old) fs.rmSync(path.join(dir, n), { force: true }); }
  } catch { /* the timer then books this stretch as code */ }
}
/** The repository's build commands (git config sanad.build, every entry), as one string; '' when none is named. */
export function buildSetting(repo) { return git(repo, ['config', '--get-all', 'sanad.build']).replace(/\r/g, ''); }
/** The saved whole run as written, or null. */
export function readFullRun(repo) {
  try {
    const r = JSON.parse(fs.readFileSync(fullRunFile(repo), 'utf8'));
    if (!r || typeof r !== 'object') return null;
    return { kind: r.kind, tree: r.tree, head: r.head, base: r.base, inputs: r.inputs, ok: r.ok, builds: r.builds, notes: typeof r.notes === 'string' ? r.notes : '' };
  } catch { return null; }
}
/** Whether the saved whole run is for this tree, HEAD, base, these list files and this notes folder (`notes`, a full path). */
export function fullRunFits(repo, record, { tree, inputs, base, notes }) {
  const head = git(repo, ['rev-parse', 'HEAD']);
  return Boolean(record && tree && head) && record.ok === true && record.tree === tree && record.head === head && String(record.base || '') === baseRev(repo, base, head, record.builds) && String(record.inputs || '') === String(inputs || '')
    && fullRunNotesFit(record, notes);
}
function readAll() {
  try { const j = JSON.parse(fs.readFileSync(cacheFile(), 'utf8')); return j && typeof j.entries === 'object' ? j : { entries: {} }; }
  catch { return { entries: {} }; }
}
export function lookup(key) {
  if (!key) return null;
  return readAll().entries[key] || null;
}
// Keeps the passed results of this run; the oldest go first past KEEP entries.
export function remember(results) {
  // An answer that is data (the size check's JSON) is kept whole or not at all: a cut one could not be read.
  const isData = (r) => /^\s*\{/.test(String(r.out || ''));
  const kept = results.filter(r => r && r.key && r.code === 0 && !r.cached && !(isData(r) && String(r.out).length > 2000000));
  if (!kept.length) return;
  // Two runs remember at the same time: a short lock folder keeps one from erasing the other's entry.
  const lock = cacheFile() + '.lock';
  let locked = false;
  try { fs.mkdirSync(path.dirname(cacheFile()), { recursive: true }); } catch { /* the write below says nothing either */ }
  for (let i = 0; i < 200 && !locked; i++) {
    try { fs.mkdirSync(lock); locked = true; }
    catch {
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 10000) fs.rmSync(lock, { recursive: true, force: true }); } catch { /* gone */ }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  try { writeKept(kept); } finally { if (locked) { try { fs.rmSync(lock, { recursive: true, force: true }); } catch { /* gone */ } } }
}
function writeKept(kept) {
  const isData = (r) => /^\s*\{/.test(String(r.out || ''));
  const all = readAll();
  for (const r of kept) all.entries[r.key] = { at: new Date().toISOString(), name: r.name, out: isData(r) ? String(r.out) : String(r.out || '').slice(-20000), ms: r.ms };
  const keys = Object.keys(all.entries).sort((a, b) => Date.parse(all.entries[a].at) - Date.parse(all.entries[b].at));
  for (const k of keys.slice(0, Math.max(0, keys.length - KEEP))) delete all.entries[k];
  try {
    fs.mkdirSync(path.dirname(cacheFile()), { recursive: true });
    const tmp = cacheFile() + '.' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(all));
    fs.renameSync(tmp, cacheFile());
  } catch { /* no cache this time: the next run checks again */ }
}

// --- a check that runs right now ---
// One marker file per key while its check runs: { pid, at }. It counts while that process lives and the marker
// is younger than the limit (a remote check is stopped after 10 minutes).
const RUNNING_LIMIT_MS = 15 * 60 * 1000;
const runningFile = (key) => path.join(path.dirname(cacheFile()), 'pre-review-running', key + '.json');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// Who runs this key now: its marker, or null (none, a dead process, or too old; a dead marker is removed).
export function runningNow(key) {
  if (!key) return null;
  const file = runningFile(key);
  let mark;
  try { mark = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch {
    // Being written right now, or broken: it counts only while it is fresh.
    try { if (Date.now() - fs.statSync(file).mtimeMs < 5000) return { pid: 0, at: '' }; fs.rmSync(file, { force: true }); } catch { /* gone */ }
    return null;
  }
  if (mark && Number.isInteger(mark.pid) && alive(mark.pid) && Date.now() - Date.parse(mark.at) < RUNNING_LIMIT_MS) return mark;
  try { fs.rmSync(file, { force: true }); } catch { /* gone */ }
  return null;
}
// Takes the key for this process. false: another process holds it, and the caller waits for it.
export function claim(key) {
  if (!key) return true;
  const file = runningFile(key);
  for (let i = 0; i < 2; i++) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), { flag: 'wx' });
      return true;
    } catch (e) {
      if (e.code !== 'EEXIST') return true; // no marker can be written: run the check, as before
      if (runningNow(key)) return false;
    }
  }
  return false;
}
export function release(key) {
  if (!key) return;
  try {
    const file = runningFile(key);
    if (JSON.parse(fs.readFileSync(file, 'utf8')).pid === process.pid) fs.rmSync(file, { force: true });
  } catch { /* gone, or not ours */ }
}
