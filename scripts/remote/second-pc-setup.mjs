#!/usr/bin/env node
// second-pc-setup.mjs — makes a repository's clone on the second PC, once, by itself.
//
// 2026-12-22 (owner, 1.6.5): "The second PC must be used automatically for heavy work in every repository, including this one.
// ... When the second PC is set up and reachable, and the repository has no clone there, Sanad creates it once: a new
// folder, filled through a git bundle, then sanad.remoteRepo is set in this repository's local git config. Never reuse or
// overwrite an existing folder. Install dependencies there from the lock file only. ... Copy no login, token, credential or env
// file. Write the machine's address nowhere. ... If the setup fails or the PC is off, run here and say why in one line."
//
// Who calls it: second-pc.mjs readySecondPc, before a heavy tool asks where it runs. Nothing else sets a clone up.
//   0. Only in the owner's own session (sessionKind), asked here again, however this file is started (2026-12-22).
//   1. What is never sent is asked first, here, with no connection (notSent): a credential or env file, or a secret inside a
//      file, in the files or in the history (send-check.mjs: the commit guard's lists), submodules, LFS files, a partial or
//      shallow clone, packages with no lock file. One commit is named before that check, and only that commit is sent.
//   2. The work runs in a process of its own (`run`), so a caller that is stopped (a tool's time limit) leaves no half-made
//      state behind: it goes on, and the callers only wait for its answer. One lock per repository (its shared git folder, so
//      every work tree of it): two sessions never set up the same repository at once.
//   3. The new folder is <home there>\sanad-clones\<repository>-<6 letters>, made by one mkdir that fails when it exists.
//      The bundle holds HEAD's history; the uncommitted work goes with each sync, as before (remote-sync.sh). The folder gets
//      an id of its own in its .git (sanad-clone-id), saved here too: before anything is written there later, the id there
//      must be this one, so a folder that another repository took over is never written to (2026-12-22).
//   4. sanad.remoteRepo is set only after the folder there says FILLED with the tree of the commit here. A setup that broke
//      leaves its folder there: it is never deleted and never used again; the next try takes a new name and names the old one.
//
//   node second-pc-setup.mjs run <work folder>    sets it up now, also right after a setup that failed (one line, exit 0 or 1)
//   node second-pc-setup.mjs unseen <work folder> remote-sync.sh: the folder there is not ours any more; the next run looks again
//   node second-pc-setup.mjs real-ssh ssh|scp     the shell scripts, in a test run: exit 3 when the ssh they would start is a real
//                                                 one; `scp`: the script copies files too, so scp is asked for as well
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { UNSAFE } from './task-folder.mjs';
import { UNREAD, commonDir, cutShort, madeClone, readJson, stateFile, whyPacked, whyWorkFolder, writeJson } from './send-check.mjs';
import { commandFor } from '../../skills/gate/scripts/win-command.mjs';
import { realSshInTest } from '../../skills/gate/scripts/test-ssh.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const req = createRequire(import.meta.url);
const heart = req('../../hooks/lib/heartbeat.cjs');

// The whole setup, the longest a first run waits; the bundle's making and its size; the pause after a setup that failed.
export const LIMIT_MS = 10 * 60 * 1000;
export const BUNDLE_MS = 3 * 60 * 1000;
export const BUNDLE_MB = 500;
export const RETRY_MS = 60 * 60 * 1000;
// A clone that was seen there is asked for again after this long.
export const SEEN_MS = 24 * 60 * 60 * 1000;

const flat = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
const git = (top, args, env, more = {}) => execFileSync('git', args, { cwd: top, env, encoding: 'utf8', windowsHide: true, maxBuffer: 512 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'], ...more }).trim();
const gitGet = (top, key, env) => { try { return git(top, ['config', '--get', key], env); } catch { return ''; } };
const real = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
const recordFile = (common, env) => stateFile(common, env, '.json');

/** Whose session this is (lib/bot-session.cjs: the launcher's own variables): 'owner', 'bot' or 'unknown'. Never throws. */
export function sessionKind(top, env = process.env) {
  try {
    const lib = req('../../hooks/lib/bot-session.cjs');
    if (!lib.mayBeBot(env)) return 'owner';
    const s = lib.botSessionBounded(top, env);
    return s.bot === true ? 'bot' : s.unknown === true ? 'unknown' : 'owner';
  } catch { return 'unknown'; }
}
const leftWords = (left) => (left && left.length ? ` (unfinished folder${left.length === 1 ? '' : 's'} of an earlier setup there, never deleted by Sanad: ${left.join(', ')})` : '');

const LOCK = /(^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/;
// Packages these ecosystems need before a run, with no install from a lock file that Sanad does for sure.
const NO_SURE_INSTALL = /(^|\/)(?:requirements[^/]*\.txt|pyproject\.toml|Pipfile|setup\.py|Gemfile|composer\.json)$/;
const depth = (f) => f.split('/').length;
const shallowest = (files) => { const d = Math.min(...files.map(depth)); return files.filter((f) => depth(f) === d); };
/** Why the packages could not be installed there from a lock file, or ''. Only the manifests nearest the top count: a deeper one is a fixture as often as not. */
export function noLockFor(files, read) {
  const lists = (f) => { try { const j = JSON.parse(read(f)); return ['dependencies', 'devDependencies', 'optionalDependencies'].some((k) => j[k] && Object.keys(j[k]).length); } catch { return false; } };
  const locked = files.filter((f) => LOCK.test(f)).map((f) => path.posix.dirname(f));
  const covered = (f) => { for (let d = path.posix.dirname(f); ; d = path.posix.dirname(d)) { if (locked.includes(d)) return true; if (d === '.') return false; } };
  const packages = files.filter((f) => /(^|\/)package\.json$/.test(f) && !/(^|\/)node_modules\//.test(f) && lists(f));
  const open = packages.length ? shallowest(packages).find((f) => !covered(f)) : '';
  if (open) return `${open} names packages and no lock file covers it`;
  const other = files.filter((f) => NO_SURE_INSTALL.test(f) && !/(^|\/)node_modules\//.test(f));
  return other.length ? `the packages of ${shallowest(other)[0]} have no install from a lock file that Sanad does` : '';
}

/**
 * Why this repository is not sent to the second PC, or ''. Every file a sync would send counts: tracked, and new files git does
 * not ignore; and every file of the whole history of `commit` (HEAD), by name and by content (send-check.mjs whyWorkFolder: a
 * commit that passed before is not read again). `whole` false: only that; a clone is there already. What cannot be read is a no.
 * `history` false: every reason but the history's (history-yes.mjs asks the owner only when that is the one reason).
 */
export function notSent(top, { env = process.env, commit = '', whole = true, history = true } = {}) {
  try {
    if (UNSAFE.test(flat(top))) return 'this folder\'s path holds a shell sign';
    const blocked = whyWorkFolder(top, { env, commit, history });
    if (blocked || !whole) return blocked;
    const list = (...args) => git(top, ['ls-files', '-z', ...args], env).split('\0').filter(Boolean);
    const files = [...list('-c'), ...list('-o', '--exclude-standard')];
    if (git(top, ['ls-files', '--stage'], env).split('\n').some((l) => l.startsWith('160000 '))) return 'it has submodules';
    if (list('--', ':(top,attr:filter=lfs)').length) return 'it keeps files in Git LFS';
    const cut = cutShort(top, env);
    if (cut) return cut;
    const noLock = noLockFor(files, (f) => fs.readFileSync(path.join(top, f), 'utf8'));
    return noLock ? `${noLock}, so its runs there would miss packages` : '';
  } catch { return UNREAD; }
}

// A throwaway repository (a test's, a trial's) never makes a folder on the second PC: one inside a temp folder. And inside a
// test run no real PC is ever asked: only a test that names its stand-in host itself gets past this line.
const TEMP = [os.tmpdir(), process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Temp'), '/tmp', '/private/tmp', '/var/folders', '/private/var/folders'].filter(Boolean);
export function throwaway(common, host, env) {
  if (env.SANAD_TEST_SECOND_PC && env.SANAD_TEST_SECOND_PC === host && /\.invalid$/.test(host)) return '';
  if (env.NODE_TEST_CONTEXT || process.env.NODE_TEST_CONTEXT) return 'inside a test run';
  const at = flat(common).toLowerCase() + '/';
  return TEMP.some((t) => [t, real(t)].some((x) => at.startsWith(flat(x).toLowerCase() + '/'))) ? 'the repository is in a temp folder' : '';
}

// One command: { code, out, timedOut }. Its error text is never shown as it is: ssh names the machine's address there.
function run(argv, { env, timeoutMs, cwd }) {
  const how = commandFor(argv, { env, cwd });
  const r = spawnSync(how.file, how.args, { cwd, env, encoding: 'utf8', windowsHide: true, timeout: Math.max(1000, timeoutMs), maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], ...(how.verbatim ? { windowsVerbatimArguments: true } : {}) });
  return { code: r.status, out: String(r.stdout || '').replace(/\r/g, ''), timedOut: Boolean(r.error && r.error.code === 'ETIMEDOUT') };
}
// The machine by its name, then by each saved address: { line(cmd, ms), copy(files, dir, cwd, ms) } or null when none answers.
// `first`: the line it is asked with; its answer is `said`.
function connect(top, host, first, env) {
  if (realSshInTest({ env, copies: true })) return null;
  const saved = (() => { try { return git(top, ['config', '--get-all', 'sanad.remoteAddress'], env).split(/\s+/).filter((a) => /^[A-Za-z0-9][A-Za-z0-9.:_-]*$/.test(a)); } catch { return []; } })();
  for (const via of [[], ...saved.map((a) => ['-o', `HostName=${a}`])]) {
    const o = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=12', '-o', 'ServerAliveInterval=15', ...via];
    const r = run(['ssh', ...o, host, first], { env, timeoutMs: 30000 });
    if (r.code === null || r.code === 255) continue;
    return { said: r, addresses: saved, line: (cmd, timeoutMs) => run(['ssh', ...o, host, cmd], { env, timeoutMs }), copy: (files, dir, cwd, timeoutMs) => run(['scp', '-q', ...o, ...files, `${host}:${dir}/`], { env, cwd, timeoutMs }) };
  }
  return null;
}
// A path there in plain letters: cmd.exe answers another alphabet in a code page this PC cannot read for certain.
const WINDOWS = /^[A-Za-z]:\/(?:(?!["&|<>^%`$!;])[ -~])+$/;
const win = (p) => p.replace(/\//g, '\\');

// The clone's own id, in its .git folder there. `is`: cmd.exe's test that it is this one.
const ID_FILE = '.git\\sanad-clone-id';
const idIs = (id, file) => `findstr /x /c:"${id}" ${file} >nul 2>nul`;
/**
 * 'yes' | 'no' | 'other' | 'unknown' (no answer, or not a Windows path): whether the clone `project` is there. 'other': Sanad
 * made it, and what is there now does not hold its id (2026-12-22: another repository had taken the folder over, and later
 * syncs wrote into it), or the id saved here cannot be read. Such a folder is never written to; the repository gets a new one.
 */
function cloneSeen(top, host, project, env) {
  if (!WINDOWS.test(project)) return 'unknown';
  const made = madeClone(top, project, env);
  if (made && !made.id) return 'other';
  const found = made ? `(${idIs(made.id, `"${win(project)}\\${ID_FILE}"`)} && (echo CLONE-YES) || (echo CLONE-OTHER))` : '(echo CLONE-YES)';
  const c = connect(top, host, `if exist "${win(project)}\\.git" ${found} else echo CLONE-NO`, env);
  const said = c ? c.said.out.trim().split('\n').pop().trim() : '';
  return { 'CLONE-YES': 'yes', 'CLONE-NO': 'no', 'CLONE-OTHER': 'other' }[said] || 'unknown';
}

/**
 * Whether `file` is on the second PC by the same path: true, false, or null when that is not certain. 2026-12-22: a path of
 * another system, or no answer, counted as there, so a proof was sent with an env file that the second PC did not have.
 */
export function fileThere(top, { host, file, env = process.env }) {
  const at = path.resolve(file).replace(/\\/g, '/'), posix = gitGet(top, 'sanad.remoteRepo', env).startsWith('/');
  const line = !posix && WINDOWS.test(at) ? `if exist "${win(at)}" (echo FILE-YES) else echo FILE-NO`
    : posix && /^\/(?:(?!['"\\])[ -~])+$/.test(at) ? `if test -f '${at}'; then echo FILE-YES; else echo FILE-NO; fi` : '';
  const c = line ? connect(top, host, line, env) : null;
  return { 'FILE-YES': true, 'FILE-NO': false }[c ? c.said.out.trim().split('\n').pop().trim() : ''] ?? null;
}

// The lock file of one repository's setup, made whole and touched while its process works (heartbeat.cjs). A dead one is moved
// away in one step and looked at again, so two waiters never both take it. null: another process holds it.
function takeLock(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (let tries = 0; tries < 3; tries++) {
    try {
      fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
      const beat = heart.beat(file);
      return () => { beat.stop(); try { if (fs.readFileSync(file, 'utf8') === String(process.pid)) fs.rmSync(file, { force: true }); } catch { /* it dies with this process */ } };
    } catch (e) { if (e.code !== 'EEXIST') return null; }
    if (held(file)) return null;
    const grave = `${file}.gone.${process.pid}.${crypto.randomBytes(3).toString('hex')}`;
    try { fs.renameSync(file, grave); } catch { continue; }
    if (held(grave)) { try { fs.linkSync(grave, file); } catch { /* a newer lock is there */ } }
    fs.rmSync(grave, { force: true });
  }
  return null;
}
function held(file) {
  let pid = 0;
  try { pid = Number(fs.readFileSync(file, 'utf8')) || 0; } catch (e) { return e.code !== 'ENOENT'; }
  return heart.alive(file, pid || undefined);
}

/**
 * The bundle `file` of exactly `commit`, under the name HEAD. 2026-12-22: it was made from the work folder's HEAD, so a commit
 * made after the check went too, unchecked. It is made from an empty repository of its own now, whose HEAD is that commit and
 * whose objects are read from this one: nothing that moves here changes it.
 */
function bundleOf(top, commit, file, temp, env, timeout) {
  const own = path.join(temp, 'pinned.git'), objects = real(path.resolve(top, git(top, ['rev-parse', '--git-path', 'objects'], env)));
  git(top, ['init', '-q', '--bare', '--template=', `--object-format=${git(top, ['rev-parse', '--show-object-format'], env)}`, own], env);
  fs.mkdirSync(path.join(own, 'objects', 'info'), { recursive: true });
  fs.writeFileSync(path.join(own, 'objects', 'info', 'alternates'), flat(objects) + '\n');
  fs.writeFileSync(path.join(own, 'HEAD'), commit + '\n');
  git(top, ['--git-dir', own, 'bundle', 'create', '-q', file, 'HEAD'], env, { timeout });
}

/** The setup itself, under the lock: { ok, why, dir, left, down }. `left`: every unfinished folder there, the earlier ones too. */
function setUp(top, { host, env, left = [], end }) {
  const no = (why, more = {}) => ({ ok: false, why, left, ...more });
  const ms = (most) => Math.max(1000, Math.min(most, end - Date.now()));
  let commit = '', tree = '';
  try { [commit, tree] = git(top, ['rev-parse', 'HEAD^{commit}', 'HEAD^{tree}'], env).split('\n').map((l) => l.trim()); } catch { /* no commit: said by the check */ }
  const blocked = notSent(top, { env, commit });
  if (blocked) return no(`this repository is not sent to ${host}: ${blocked}`, { local: true });
  const before = gitGet(top, 'sanad.remoteRepo', env);
  const c = connect(top, host, 'echo %USERPROFILE%', env);
  if (!c) return no(`${host} does not answer`, { down: true });
  // No address of the machine in a line or a record: ssh and git may print one.
  const clean = (text) => c.addresses.reduce((t, a) => t.split(a).join(host), String(text)).slice(0, 300);
  const home = flat(c.said.out.trim().split('\n').pop().trim());
  if (!WINDOWS.test(home)) return no(`${host} is not a Windows PC whose ssh shell is cmd.exe and whose home folder has a plain name`);
  const node = gitGet(top, 'sanad.remoteNode', env) || 'node';
  if (UNSAFE.test(node)) return no('sanad.remoteNode holds a shell sign');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-setup-'));
  try {
    const bundle = path.join(temp, 'sanad-setup.bundle');
    try { bundleOf(top, commit, bundle, temp, env, ms(BUNDLE_MS)); }
    catch { return no(`the copy of the repository could not be made in ${BUNDLE_MS / 60000} minutes`); }
    const mb = Math.ceil(fs.statSync(bundle).size / 1024 / 1024);
    if (mb > BUNDLE_MB) return no(`the repository's history is ${mb} MB, over the ${BUNDLE_MB} MB a first copy may send`);
    // 1.6.8 item 2: what the pack itself holds is read before it goes.
    const held = whyPacked(top, { file: bundle, commit, whole: true, env, limitMs: ms(BUNDLE_MS) });
    if (held) return no(`the copy made for ${host} is not sent: ${held}`, { local: true });
    fs.copyFileSync(path.join(here, 'task-folder.mjs'), path.join(temp, 'sanad-task-folder.mjs'));
    const repoName = path.basename(path.basename(flat(commonDir(top, env))) === '.git' ? path.dirname(commonDir(top, env)) : commonDir(top, env));
    const name = `${repoName.replace(/\.git$/, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 40).replace(/[-.]+$/, '') || 'repo'}-${crypto.randomBytes(3).toString('hex')}`;
    const dir = `${home}/sanad-clones/${name}`;
    // mkdir fails on a folder that is there, so an existing folder is never used.
    const id = crypto.randomBytes(16).toString('hex');
    const made = c.line(`mkdir "${win(dir)}" && cd /d "${win(dir)}" && git init -q && (echo ${id})>${ID_FILE} && echo SANAD-MADE`, ms(60000));
    if (!/^SANAD-MADE\s*$/m.test(made.out)) return no(`a new folder with git could not be made on ${host}`, { left: [...left, dir] });
    const broke = (why) => no(why, { left: [...left, dir] });
    if (c.copy(['sanad-setup.bundle', 'sanad-task-folder.mjs'], `${dir}/.git`, temp, ms(LIMIT_MS)).code !== 0) return broke(`the copy to ${host} did not arrive`);
    const autocrlf = gitGet(top, 'core.autocrlf', env);
    const fill = c.line(`cd /d "${win(dir)}" && ${idIs(id, ID_FILE)} && "${win(node)}" .git\\sanad-task-folder.mjs fill --project "${dir}" --commit ${commit} --tree ${tree}${/^(?:true|false|input)$/.test(autocrlf) ? ` --autocrlf ${autocrlf}` : ''}`, ms(LIMIT_MS));
    const filled = /^FILLED ([0-9a-f]+)\s*$/m.exec(fill.out);
    if (fill.code !== 0 || !filled || filled[1] !== tree) {
      const failed = /^FAILED: (.*)$/m.exec(fill.out);
      return broke(fill.timedOut ? `the setup on ${host} took more than ${LIMIT_MS / 60000} minutes` : failed ? `on ${host}: ${clean(failed[1])}` : `the setup on ${host} gave no answer`);
    }
    if (gitGet(top, 'sanad.remoteRepo', env) !== before) return broke('sanad.remoteRepo was set by hand meanwhile, and it is used');
    // The mark says Sanad made this clone (send-check.mjs madeClone: what it never sends is asked before every use) and holds
    // the clone's own id. The clone's name last: the second PC counts only from that moment.
    git(top, ['config', '--local', 'sanad.remoteMade', `${dir}|${id}`], env);
    git(top, ['config', '--local', 'sanad.remoteRepo', dir], env);
    return { ok: true, why: '', dir, left };
  } finally { try { fs.rmSync(temp, { recursive: true, force: true }); } catch { /* the temp cleaner */ } }
}

// 2026-12-22 (owner, 1.6.5): "Bot sessions and unknown sessions keep today's rules": a bot that went on with a task the owner
// had approved for the second PC made a clone there. The session that asks counts, never the task's record.
const NOT_OWNER = 'only the owner\'s own session sets a repository up there';
const useIt = (seen) => seen === 'yes' || seen === 'unknown';
// 2026-12-22 (review of 1.6.5): the saved clone is not there (any more), so the setup makes another one. It is kept in the record:
// the owner's question about the history (history-yes.mjs) never came for a clone he had set by hand that was gone.
const goneMark = (host, project) => `${host}|${flat(project)}`;
/** Whether the last look at `host` said that the clone `project` is not there. */
export const cloneGone = (top, host, project, env = process.env) => readJson(recordFile(commonDir(top, env), env)).gone === goneMark(host, project);
/** `run`: the setup under the repository's lock, its answer in the record. { ok, why, dir, left } or { busy: true }. */
export function runSetup(top, { env = process.env } = {}) {
  const host = gitGet(top, 'sanad.remoteHost', env);
  if (!host) return { ok: false, why: 'no sanad.remoteHost is set', left: [] };
  const common = commonDir(top, env), file = recordFile(common, env);
  const out = throwaway(common, host, env);
  if (out) return { ok: false, why: out, left: [] };
  if (sessionKind(top, env) !== 'owner') return { ok: false, why: NOT_OWNER, left: [] };
  const free = takeLock(file.replace(/json$/, 'lock'));
  if (!free) return { busy: true };
  try {
    const old = readJson(file), left = Array.isArray(old.left) ? old.left.map(String) : [];
    const project = flat(gitGet(top, 'sanad.remoteRepo', env));
    // Another session's setup ended while this one waited for the lock, or the clone is there after all.
    const seen = project ? cloneSeen(top, host, project, env) : 'no';
    let r;
    if (useIt(seen)) r = { ok: true, why: '', dir: project, left };
    else { try { r = setUp(top, { host, env, left, end: Date.now() + LIMIT_MS }); } catch (e) { r = { ok: false, why: `the setup stopped (${String((e && e.code) || (e && e.name) || 'error')})`, left }; } }
    writeJson(file, { version: 1, at: new Date().toISOString(), ok: r.ok, why: r.why, left: r.left, ...(r.down ? { down: true } : {}), ...(r.local ? { local: true } : {}), ...(project && !r.ok ? { gone: goneMark(host, project) } : {}), ...(r.ok ? { host, clone: r.dir, ...(seen === 'unknown' ? {} : { seenAt: new Date().toISOString() }) } : {}) });
    return r;
  } finally { free(); }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/**
 * The repository's clone on the second PC, made when there is none: { ok: true, changed } when a clone can be used (`changed`:
 * it was made just now), or { ok: false, why } with the one reason the work stays here. `project`: sanad.remoteRepo as it is
 * now. `waitMs`: the longest wait for a setup that runs; it goes on by itself after that. Never throws.
 */
export async function cloneThere(top, { host, project = '', env = process.env, say = () => {}, waitMs = LIMIT_MS + 30000, stepMs = 500 } = {}) {
  try {
    const common = commonDir(top, env), file = recordFile(common, env), lock = file.replace(/json$/, 'lock');
    const out = throwaway(common, host, env);
    if (out) return project ? { ok: true, changed: false } : { ok: false, why: out, quiet: true };
    if (sessionKind(top, env) !== 'owner') return project ? { ok: true, changed: false } : { ok: false, why: NOT_OWNER };
    let rec = readJson(file);
    if (project) {
      const fresh = rec.ok && rec.host === host && rec.clone === project && Date.now() - Date.parse(rec.seenAt) < SEEN_MS;
      if (fresh) return { ok: true, changed: false };
      const seen = cloneSeen(top, host, project, env);
      // No answer: the run's own tools say so (REMOTE-DOWN) and take the work here, as before.
      if (seen === 'yes') writeJson(file, { version: 1, at: new Date().toISOString(), ok: true, why: '', left: Array.isArray(rec.left) ? rec.left : [], host, clone: project, seenAt: new Date().toISOString() });
      if (useIt(seen)) return { ok: true, changed: false };
      if (!held(lock)) { rec = { ...readJson(file), gone: goneMark(host, project) }; writeJson(file, rec); }
      if (seen === 'other') say(`SECOND PC: the folder ${project} on ${host} is not this repository's any more; it is left as it is`);
    }
    const blocked = notSent(top, { env });
    if (blocked) return { ok: false, why: `this repository is not sent to ${host}: ${blocked}` };
    const next = Date.parse(rec.at) + RETRY_MS;
    if (rec.ok === false && !rec.down && !rec.local && Date.now() < next) return { ok: false, why: `the last setup on ${host} failed: ${rec.why}${leftWords(rec.left)}; the next try is after ${new Date(next).toISOString().slice(11, 16)} UTC` };
    const asked = Date.now();
    if (!held(lock)) {
      say(`SECOND PC: this repository gets its own folder on ${host} now, once (at most ${LIMIT_MS / 60000} minutes)${leftWords(rec.left)}`);
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'run', top], { cwd: top, env, detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', () => { /* no answer comes: said below */ });
      child.unref();
    } else say(`SECOND PC: another session sets this repository up on ${host}; this one waits for it`);
    for (let quiet = 0; Date.now() - asked < waitMs;) {
      await sleep(stepMs);
      const working = held(lock);
      rec = readJson(file);
      if (!working && Date.parse(rec.at) >= asked - 1000) return rec.ok ? { ok: true, changed: true, dir: rec.clone } : { ok: false, why: `${rec.down ? '' : 'the setup failed: '}${rec.why}${leftWords(rec.left)}` };
      // The setup's process is gone (or never started) and left no answer.
      quiet = working ? 0 : quiet + stepMs;
      if (quiet > 45000) return { ok: false, why: `the setup on ${host} ended with no answer` };
    }
    return { ok: false, why: `${host} is still being set up for this repository; later runs go there` };
  } catch (e) { return project ? { ok: true, changed: false } : { ok: false, why: `the setup could not start (${String((e && e.code) || (e && e.name) || 'error')})` }; }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase();
if (isMain) {
  const [cmd, top] = process.argv.slice(2);
  if (!['run', 'unseen', 'real-ssh'].includes(cmd) || !top) { console.error('usage: second-pc-setup.mjs run|unseen <work folder> | real-ssh ssh|scp'); process.exitCode = 2; }
  else if (cmd === 'real-ssh') process.exitCode = realSshInTest({ forBash: true, copies: top === 'scp' }) ? 3 : 0;
  else if (cmd === 'unseen') {
    const file = recordFile(commonDir(top), process.env), { seenAt, ...rec } = readJson(file);
    if (seenAt) writeJson(file, rec);
  } else {
    const r = runSetup(path.resolve(top));
    console.log(r.busy ? 'SECOND PC: another setup of this repository runs now' : r.ok ? `SECOND PC: this repository has its folder there: ${r.dir}` : `SECOND PC: not set up — ${r.why}${leftWords(r.left)}`);
    process.exitCode = r.ok ? 0 : 1;
  }
}
