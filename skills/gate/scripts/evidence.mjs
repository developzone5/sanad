import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { spawn, execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';   // 2026-12-15 (owner, 1.5.0 item 37): remote-services.sh's path
import { isMain } from './is-main.mjs';
import { besidePair, holdTestMachine, keepLocked, leavePair, leftAlive, THIS_PC } from './test-machine-lock.mjs';
import { placeRun } from './place-run.mjs';
import { realSshInTest } from './test-ssh.mjs';
import { holdToLimit, heldLine, workerArgs } from './cores.mjs';
import { sessionSuite, suiteRecordFile, suiteRecorder } from './wait-job.mjs';
import { taskDirOf, readTask } from './notes-dir.mjs';
import { spawnInJob } from './win-job.mjs';
import { checkedStart, raisedLine, raisedTool } from './raised-run.mjs';   // 1.6.4 item 8: a run on a Windows second PC, raised there
import { openBound } from './bound-run.mjs';   // 1.6.5: the tree before, the run and the tree after in one connection
import { bashFirst, bashThere, gitBash } from './git-bash.mjs';
// 2026-12-15 (owner, 1.5.0 item 46): a suite run on code that changed is stopped and run again on the new code.
import { runFresh, STALE_KIND, SOURCE_CHANGED as STALE_SOURCE_CHANGED } from './stale-run.mjs';
// 2026-12-16 (hand-over F32, item 39): a passing local Node run keeps the load record of its tree (rerun-scope.mjs).
import { loadsFolder, picksTests, saveLoads } from './rerun-scope.mjs';
import { answerHelp } from './help.mjs';
import { faultLine, remoteTool } from './remote-tools.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `evidence.mjs — runs one check (a test, build or lint command) and keeps its full output and a receipt the guards read.
Usage: node evidence.mjs --spec <absolute JSON file>
  The spec names executable, args, cwd and outputRoot (gate/reference/command-evidence.md). Run it alone, never behind a pipe.
Example: node {script} --spec /work/notes/shop-142/evidence-1.json`);

// The task's own folder on the test machine (2026-12-06, task-folder.mjs). A copy of this file without the remote tools
// beside it binds no ssh run, so such a run is refused (lineProblem), never bound to the wrong folder.
// 2026-12-11 (owner, PR 1 item 3): "Sanad uses the second PC only when I type in plain English that I want it, and only
// for that task." The folder there counts only when the owner asked for the second PC in this task (second-pc.mjs
// taskThere); with the setting alone an ssh run is bound to nothing and refused, and the check runs on this PC.
let taskOf = () => null, faultSaid = '';
const sayFault = (e) => { const line = faultLine(e); if (line !== faultSaid) process.stderr.write(line + '\n'); faultSaid = line; };
try { const tools = await remoteTool('second-pc.mjs'); if (tools) taskOf = tools.taskThere; } catch (e) { sayFault(e); }

// Credential key names are matched as whole words after splitting camelCase,
// PascalCase, snake_case and kebab-case (accessToken, ClientSecret, x-api-key
// all read like access_token). The plural `tokens` is a usage counter
// (input_tokens) unless its value is non-numeric.
const CREDENTIAL_WORDS = new Set(['password', 'passwords', 'passwd', 'pwd', 'passphrase', 'secret', 'secrets', 'token', 'credential',
  'credentials', 'authorization', 'cookie', 'cookies', 'apikey', 'accesskey', 'privatekey', 'secretkey']);
const CREDENTIAL_PAIRS = new Set(['api_key', 'access_key', 'private_key', 'client_key', 'signing_key', 'connection_string', 'connection_strings']);

function keyWords(key) {
  return String(key).replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2').replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_').toLowerCase().split('_').filter(Boolean);
}

export function isSensitiveKey(key, value) {
  const words = keyWords(key);
  if (words.some(w => CREDENTIAL_WORDS.has(w))) return true;
  if (words.some((w, i) => i > 0 && CREDENTIAL_PAIRS.has(words[i - 1] + '_' + w))) return true;
  return words.includes('tokens') && value !== undefined && !/^-?\d+(?:\.\d+)?$/.test(String(value).replace(/^["']|["']$/g, ''));
}

function redactText(text, secrets = [], withEnv = true) {
  let value = String(text);
  const fromEnv = !withEnv ? [] : Object.entries(process.env).filter(([key]) => /TOKEN|SECRET|PASSWORD|API_?KEY|CONNECTION_?STRING/i.test(key) && !/_TOKENS$/i.test(key)).map(([, v]) => v);
  const values = [...secrets, ...fromEnv.filter(v => typeof v === 'string' && !/^\d+$/.test(v.trim()))].filter(v => typeof v === 'string').flatMap(v => [v, ...v.split(/\r?\n/)]).filter(v => v.length >= 4).sort((a, b) => b.length - a.length);
  for (const secret of values) value = value.split(secret).join('[REDACTED]');
  return value
    .replace(/\b((?:cookie|set-cookie|authorization)\s*:\s*)[^\r\n]+/gi, '$1[REDACTED]')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9+/_.=-]+/gi, '$1 [REDACTED]')
    .replace(/(["']?)([A-Za-z_][\w.-]*)\1(\s*[:=]\s*)("[^"\r\n]*"|'[^'\r\n]*'|[^\s,;\r\n}\]]+)/g,
      (whole, quote, key, sep, found) => isSensitiveKey(key, found) && found !== '[REDACTED]' ? quote + key + quote + sep + (/^["']/.test(found) ? found[0] + '[REDACTED]' + found[0] : '[REDACTED]') : whole)
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[REDACTED]')
    .replace(/\b(?:sk-|ghp_|github_pat_)[A-Za-z0-9_-]{12,}\b/g, '[REDACTED]');
}

export function redact(text, secrets = []) {
  const input = String(text);
  if (/^\s*[\[{]/.test(input)) {
    try {
      // Numbers, booleans and null are never credentials; masking them would
      // break usage counters (input_tokens) that review receipts rely on.
      const walk = value => {
        if (typeof value === 'string') return redactText(value, secrets);
        if (Array.isArray(value)) return value.map(walk);
        if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, v]) =>
          [key, v !== null && typeof v !== 'number' && typeof v !== 'boolean' && isSensitiveKey(key, typeof v === 'string' ? v : 'object') ? '[REDACTED]' : walk(v)]));
        return value;
      };
      return JSON.stringify(walk(JSON.parse(input))) + (input.endsWith('\n') ? '\n' : '');
    } catch { /* Non-JSON process text uses the text masker. */ }
  }
  return redactText(input, secrets);
}

// 2026-11-18: the receipt's own command words (executable and args) are masked with the spec's `secrets` and
// the key=value patterns only, never with environment values: with DB_PASSWORD=test in the environment, the
// word `test` of `npm-cli.js test` became [REDACTED], and the scanner read the passing receipt as another command.
// The logs keep the environment masking.
export function redactCommand(text, secrets = []) { return redactText(String(text), secrets, false); }

// Buffer incomplete lines so a secret split across process chunks is masked
// before reaching disk. Hitting the bound is a failure, never a clean truncation.
export function evidenceLog(file, { maxBytes = 8 * 1024 * 1024, secrets = [] } = {}) {
  if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > 64 * 1024 * 1024 || !Array.isArray(secrets) || secrets.some(s => typeof s !== 'string')) throw new Error('Invalid evidence bounds or secret list.');
  fs.writeFileSync(file, '', { flag: 'wx', mode: 0o600 });
  let pending = '', bytes = 0, closed = false;
  const append = text => { for (const line of text.match(/[^\n]*\n|[^\n]+$/g) || []) fs.appendFileSync(file, redact(line, secrets)); };
  return {
    write(chunk) {
      if (closed) throw new Error('Evidence log is closed.');
      const text = String(chunk); bytes += Buffer.byteLength(text);
      if (bytes > maxBytes) { pending = ''; append('\n[EVIDENCE LIMIT EXCEEDED; INCOMPLETE]\n'); closed = true; throw new Error('Evidence exceeded its byte bound.'); }
      pending += text;
      const end = pending.lastIndexOf('\n');
      if (end >= 0) { append(pending.slice(0, end + 1)); pending = pending.slice(end + 1); }
    },
    close() { if (!closed) { append(pending); pending = ''; closed = true; } },
    get bytes() { return bytes; },
  };
}

// 2026-12-16 (Codex review PR 113, family 11, rounds 1 and 2). A process is stopped only while the command itself has not
// ended (until then its pid and group id name no other process), at once and forced: SIGKILL to its own process group
// (macOS, Linux: spawn `detached`), taskkill /T /F on Windows. After it ended nothing is sent again; its group is only
// probed. A member left, an output pipe still held, or a stop not confirmed: the run fails and the PC it ran on stays
// locked by a kept lock file naming its pid and group (round 3: released by Sanad itself once none of them is alive).
// Never seen: a process moved out of its group (macOS, Linux). Windows (2026-12-17, owner, item 1 after 1.6.0): the
// command runs in a job box (win-job.mjs), so every process it started ends with it, at a normal end and at a stop.
const OWN_GROUP = process.platform !== 'win32';
const running = (child) => child.exitCode === null && child.signalCode === null;
/** Stops the child's whole tree while the child runs. Resolves true when the stop was confirmed (Windows: taskkill answered 0). */
function stopTree(child) {
  if (!child.pid || !running(child)) return Promise.resolve(false);   // ended: its tree can no longer be named for sure
  if (OWN_GROUP) { try { process.kill(-child.pid, 'SIGKILL'); return Promise.resolve(true); } catch { return Promise.resolve(false); } }
  return new Promise((resolve) => {
    const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, shell: false, stdio: 'ignore', timeout: 5000 });
    killer.once('error', () => { if (running(child)) child.kill(); resolve(false); });
    killer.once('close', code => { if (code && running(child)) child.kill(); resolve(code === 0); });
  });
}
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
// After the command ended: a confirmed stop (or none), and on macOS and Linux its group empty within 3 s.
async function treeGone(child, stopping) {
  const reached = stopping ? await stopping : true;
  if (!reached) return false;
  if (!OWN_GROUP || !child.pid) return true;
  const group = { groups: [child.pid] };
  for (const end = Date.now() + 3000; leftAlive(group) && Date.now() < end;) await sleepMs(100);
  return !leftAlive(group);
}
const LEFT_ALIVE = 'A process of this run may still be alive after it ended, so the run failed (the LOCK KEPT line says which).';

function sourceGit(cwd, args, extraEnv = {}, input) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  return execFileSync('git', args, { cwd, env: { ...env, GIT_OPTIONAL_LOCKS: '0', ...extraEnv }, input, encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 8 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}

// Untracked, not ignored: git lists a folder that is its own repository as `dir/` (nested), every other one as a file.
function untrackedInfo(toplevel) {
  const all = sourceGit(toplevel, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean);
  return { nested: all.filter(p => p.endsWith('/')), files: all.filter(p => !p.endsWith('/')) };
}

function sourceTree(toplevel) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-check-index-'));
  try {
    const env = { GIT_INDEX_FILE: path.join(scratch, 'index') };
    // Reconstruct tracked entries, including forced-added ignored paths, without
    // copying assume-unchanged/skip-worktree flags. Refresh only this temp index.
    const entries = sourceGit(toplevel, ['ls-files', '--stage', '-z']);
    sourceGit(toplevel, ['read-tree', '--empty'], env);
    if (entries) sourceGit(toplevel, ['update-index', '-z', '--index-info'], env, entries);
    // 2026-11-18: an untracked folder that is its own Git repository (a scratch clone, a tool's fixture) cannot be
    // pushed with this repository, and `git add` fails on it before the check judges anything. It is left out of the
    // temp index. Only a tracked 160000 entry (a real submodule) still blocks, below.
    const left = untrackedInfo(toplevel).nested.map(dir => ':(exclude,literal)' + dir.replace(/\/+$/, ''));
    sourceGit(toplevel, ['add', '-A', '--', '.', ...left], env);
    const gitlink = /^160000 \S+ \d\t(.+)$/m.exec(sourceGit(toplevel, ['ls-files', '--stage'], env));
    if (gitlink) throw new Error(`Submodule source cannot be bound by this check (${gitlink[1]}).`);
    const tree = sourceGit(toplevel, ['write-tree'], env);
    if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(tree)) throw new Error('Invalid Git source tree.');
    return tree;
  } finally {
    // mkdtemp returns our newly-created child of the fixed OS temporary root.
    if (path.dirname(path.resolve(scratch)) !== path.resolve(os.tmpdir()) || !path.basename(scratch).startsWith('workflow-check-index-')) throw new Error('Invalid temporary index location.');
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

// While a source-bound check runs, an edit inside its repository changes the tree
// and voids the whole run (2026-11-05: a full suite was lost twice that way). The
// run holds a lock file for that time; hooks/check-lock-guard.js reads the same
// folder and refuses such an edit. A lock is a guard rail, never a reason to
// refuse the check, so any lock error is ignored.
// 2026-12-11 (owner, PR 1 item 10): "the process that holds a lock touches the lock file every few seconds; a lock not
// touched for 15 seconds is dead. One way on all three systems." This run touches its lock every 3 s from a worker thread
// (hooks/lib/heartbeat.cjs), so a reader needs no system lookup of when the process started (the old pidStartedAt, read
// through PowerShell, /proc or ps). A copy of this file without the hooks beside it beats nothing: its lock then counts
// for 15 s only, the safe side for a guard rail.
const heartbeat = (() => { try { return createRequire(import.meta.url)('../../../hooks/lib/heartbeat.cjs'); } catch { return null; } })();
export function checkLockDir() { return process.env.SANAD_CHECK_LOCK_DIR || path.join(os.homedir(), '.claude', 'state', 'check-locks'); }
function takeLock(receipt, timeoutMs) {
  try {
    const dir = checkLockDir();
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, receipt.runId + '.json');
    fs.writeFileSync(file, JSON.stringify({ toplevel: receipt.source.toplevel, pid: process.pid, runId: receipt.runId, startedAt: receipt.startedAt,
      expiresAt: new Date(Date.now() + timeoutMs + 60000).toISOString(), command: [receipt.executable, ...receipt.args].join(' ').slice(0, 300) }), { flag: 'wx' });
    const beat = heartbeat ? heartbeat.beat(file) : { stop() {} };
    return { file, stop: () => beat.stop() };
  } catch { return null; }
}

// 2026-11-12: a check that runs over ssh inside the test machine's clone (git config sanad.remoteHost +
// sanad.remoteRepo) proved nothing about THIS folder's code when another task had put its own code
// there: every worktree of a repository shares that one clone, and the receipt was bound to the local
// tree only. Such a run is now bound to the clone as well: the clone must hold exactly the local tree
// before the command starts (otherwise the command does not start: a run on other code is a wasted
// run) and still hold it when the command ends. The test machine runs Windows, as for remote-sync.sh.
function configValue(cwd, key) { try { return sourceGit(cwd, ['config', '--get', key]); } catch { return ''; } }
// 2026-12-06 (owner, part 2): each work folder has its own folder there (task-folder.mjs); a run is bound to that folder,
// not to the shared clone, which no task's sync moves any more.
export function remoteTarget(executable, args, toplevel) {
  if (!/^ssh(?:\.exe)?$/i.test(path.basename(String(executable)))) return null;
  const task = taskOf(toplevel);
  if (!task) return null;
  const host = task.host, repo = task.folder;
  // 2026-11-18: the host is the same machine in any case and with a `user@` in front (DESKTOP-PC2, desktop-pc2,
  // tester@DESKTOP-PC2); and the line must `cd /d` into the clone (or a folder inside it) as its LAST cd, not only
  // mention its path: a sibling folder App-old beside App, or a later cd, is another folder's code.
  const at = args.findIndex(a => hostName(a) === hostName(host));
  if (at < 0 || at === args.length - 1) return null;
  if (!lastCdInside(args.slice(at + 1).join(' '), repo)) return null;
  // 1.6.4 item 8: the clone (`project`) holds the raise tool there (raised-run.mjs); `node` runs it.
  return { host, repo, sshArgs: args.slice(0, at + 1), project: task.project || '', node: task.node || 'node' };
}
const hostName = h => String(h).replace(/^.*@/, '').toLowerCase();
// The remote line with the pinned Node's folder first on its path (2026-11-25), as red-proof.mjs builds its remote command:
// cmd.exe on a Windows clone (`set "PATH=<dir>;%PATH%" && …`), a POSIX shell otherwise. `args` unchanged when no folder is
// pinned (a bare `node`), or when the folder holds a sign the shell reads.
export function withPinnedNode(args, remote, remoteNode, say = () => {}) {
  const node = String(remoteNode || '');
  const dir = /[\\/]/.test(node) ? path.posix.dirname(node.replace(/\\/g, '/')) : '';
  if (!dir) return args;
  if (/["'%&|<>^`$!;\r\n]/.test(dir)) { say(`NOTE: the pinned Node's folder (${dir}) holds a sign the shell reads, so it is not put first on the path of the test machine`); return args; }
  const at = remote.sshArgs.length;
  if (at >= args.length) return args;
  const windows = /^[A-Za-z]:[\\/]/.test(String(remote.repo));
  const first = windows ? `set "PATH=${dir.replace(/\//g, '\\')};%PATH%" && ` : `PATH='${dir}':"$PATH"; `;
  return [...args.slice(0, at), first + args[at], ...args.slice(at + 1)];
}
const flatPath = text => String(text).replace(/\\/g, '/').toLowerCase();
// True when the last cd / chdir / pushd of a remote line (cmd.exe) ends in `repo` or a folder inside it. A relative
// cd is read from the folder before it; with no cd, or an unreadable one (a variable), the line is not in the clone.
// 2026-11-18: a cd written without a space (`cd..\x`, `cd\x`, `cd/d x`) is read too; any cd-like command word the
// reading below cannot parse (`popd`, `cd%X%`, a bare `cd`) makes the line "not in the clone".
function lastCdInside(line, repo) {
  const root = flatPath(repo).replace(/\/+$/, '');
  let current = null;
  const text = String(line);
  const readable = [...text.matchAll(/(?:^|[&|;(])\s*@?(?:cd|chdir|pushd)(?=[\s.\\/"])(?:\s*\/d(?=\s))?\s*("[^"]*"|[^\s&|;)]+)/gi)];
  const cdWords = [...text.matchAll(/(?:^|[&|;(])\s*@?(?:cd|chdir|pushd|popd)(?![\w-])/gi)];
  if (readable.length !== cdWords.length) return false;
  for (const found of readable) {
    const target = flatPath(found[1].replace(/"/g, '')).replace(/\/+$/, '');
    if (/[%$]/.test(target)) current = null;
    else if (/^(?:[a-z]:)?\//.test(target)) current = path.posix.normalize(target);
    else current = current ? path.posix.normalize(current + '/' + target) : null;
  }
  return current !== null && (current === root || current.startsWith(root + '/'));
}
// The words of a bound remote line (after the program word of each command) that name a place outside the clone,
// each read from the folder of the last cd before it (2026-11-18). Options, node_modules and the workflow's tool
// folders are not places; a word with a variable cannot be read and is left alone.
function remoteStray(line, repo) {
  const root = flatPath(repo).replace(/\/+$/, '');
  const inside = p => p === root || p.startsWith(root + '/');
  let current = null;
  for (const words of commandSegments(String(line))) {
    const cd = /^@?(?:cd|chdir|pushd|popd)(?![\w-])(.*)$/i.exec(words[0]);
    if (cd) {
      const rest = [cd[1], ...words.slice(1)].filter(Boolean).filter((w, i) => !(i === 0 && /^\/d$/i.test(w)));
      const target = flatPath(rest[0] || '').replace(/\/+$/, '');
      if (!target || /[%$]/.test(target) || /^popd/i.test(words[0])) current = null;
      else if (/^(?:[a-z]:)?\//.test(target)) current = path.posix.normalize(target);
      else current = current ? path.posix.normalize(current + '/' + target) : null;
      continue;
    }
    for (let word of words.slice(1)) {
      if (word.startsWith('-')) { if (!word.includes('=')) continue; word = word.slice(word.indexOf('=') + 1); }
      const flat = flatPath(word).replace(/\/+$/, '');
      if (!flat || /[%$<>]/.test(flat) || flat.includes('://') || /(^|\/)(?:node_modules|\.claude|\.agents|\.codex)(\/|$)/.test(flat)) continue;
      if (/^\/[a-z][^/]*$/.test(flat) || /^\/[a-z][^/]*[:=]/.test(flat)) continue;   // a switch like /d, /nologo or /p:X=Y
      let place;
      if (/^(?:[a-z]:)?\//.test(flat)) place = path.posix.normalize(flat);
      else if (current) place = path.posix.normalize(current + '/' + flat);
      else continue;
      if (!inside(place)) return word;
    }
  }
  return null;
}
function probeRemote(remote, executable, before = false) {
  if (/["&|<>^%\r\n]/.test(remote.repo)) throw new Error('Unsafe sanad.remoteRepo.');
  // 2026-12-20 (Codex attack on PR 118): `answered` when the machine answered and only its folder could not be read: no run
  // moves to this PC then (hereFallback reads a machine that gave no answer only).
  const answered = (message) => Object.assign(new Error(message), { answered: true });
  let out = '';
  try {
    // 2026-12-22 (review of 1.6.5): git leaves a file marked assume-unchanged (a small letter) or skip-worktree (S) out of its
    // changed files, so such a file is named here as one that is not certain; the copy step takes every mark off.
    out = execFileSync(executable, [...remote.sshArgs, `cd /d "${remote.repo}" && git rev-parse HEAD^^{tree} && git diff HEAD --name-status --no-renames && git ls-files --others --exclude-standard -t`
      + ' && (git ls-files -v | findstr /B /R /C:"[hsmrck] " /C:"S " & ver >nul)'],
      { encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (e) { throw Number.isInteger(e.status) && e.status !== 255 ? answered('The folder there cannot be read.') : e; }
  const lines = out.split(/\r?\n/).map(line => line.trimEnd()).filter(Boolean);
  const at = lines.findIndex(line => /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(line.trim()));
  if (at < 0) throw answered('The test machine did not name its tree.');
  // 1.6.4 item 8: whether the raise tool is there (remote-sync.sh copies it); a probe that fails says it is not.
  // 2026-12-22 (review of 1.6.5): this Sanad's own tool, byte for byte (checkedStart), never only a file of that name.
  let raise = false;
  const look = before ? checkedStart({ node: remote.node, project: remote.project }) : '';
  if (look) {
    try { raise = /^RAISE\s*$/m.test(execFileSync(executable, [...remote.sshArgs, look], { encoding: 'utf8', windowsHide: true, timeout: 30000, stdio: ['ignore', 'pipe', 'ignore'] })); } catch { raise = false; }
  }
  return { tree: lines[at].trim(), dirty: lines.slice(at + 1).join('\n'), raise };
}
// The first few paths of that changed-files text (git diff --name-status, then untracked as "? path"), for a reason line: "a.cs, b.cs, c.cs and 2 more".
function changedPaths(dirty, most = 3) {
  const paths = String(dirty).split(/\r?\n/).map(line => line.replace(/^\s*\S{1,2}\s+/, '').trim()).filter(Boolean);
  return paths.slice(0, most).join(', ') + (paths.length > most ? ` and ${paths.length - most} more` : '');
}

// 2026-11-18 (audit of the receipt promise): the tool judged a run by its exit code alone, and never looked at the
// shell line it ran. Four lines that pass for code the run did not check are refused BEFORE the command starts:
//   1. a pipe, `||`, a single `&` or `;` in the shell line (the ssh remote line, the script of cmd /c, bash -c,
//      sh -c): the exit code is the LAST command's, so `node run | findstr x` passed when the suite failed;
//   2. an ssh run that is not bound to the test machine clone (see remoteTarget), and an ssh inside another shell line;
//   3. `dotnet … --no-build` with no `dotnet build` of the same project earlier in the same line: build output is
//      not part of the source tree, so the run may test an old build;
//   4. a path argument inside another Git work tree than the one the receipt is bound to.
const SHELLS = /^(?:bash|sh|zsh|dash|ksh)$/;
// The script of a shell wrapper: { script, bash } (bash: single quotes and backslash quote too), or null.
function wrapperScript(executable, args) {
  const program = executableWord(executable);
  if (program === 'cmd') {
    const i = args.findIndex(a => /^\/[ck]$/i.test(a));
    return i >= 0 ? { script: args.slice(i + 1).join(' '), bash: false } : null;
  }
  if (SHELLS.test(program)) {
    const i = args.findIndex(a => /^-[a-z]*c[a-z]*$/.test(a));
    return i >= 0 && i + 1 < args.length ? { script: args[i + 1], bash: true } : null;
  }
  // 2026-11-18: powershell / pwsh -Command (-c): the rest of the words are the script; its quotes are ' and ", its escape a backtick.
  if (program === 'powershell' || program === 'pwsh') {
    const i = args.findIndex(a => /^-c(?:ommand)?$/i.test(a));
    return i >= 0 && i + 1 < args.length ? { script: args.slice(i + 1).join(' '), bash: false, ps: true } : null;
  }
  return null;
}
// The shell line a run hands to a shell: the ssh remote line (after the host), or a wrapper's script.
function shellLine(executable, args, remote) {
  if (executableWord(executable) === 'ssh') return { script: remote ? args.slice(remote.sshArgs.length).join(' ') : String(args[args.length - 1] || ''), bash: false };
  return wrapperScript(executable, args);
}
// The first operator outside quotes that lets an earlier command fail while the line's exit code is another command's:
// `|` `||` `;` a new line, and a single `&`. `&&` and a redirection (`2>&1`, `&>f`) are not.
function hidingOperator(script, bash, ps) {
  let quote = null;
  for (let i = 0; i < script.length; i++) {
    const ch = script[i];
    if (quote) { if (ch === quote) quote = null; else if (bash && quote === '"' && ch === '\\') i++; else if (ps && quote === '"' && ch === '`') i++; continue; }
    if (ch === '"' || ((bash || ps) && ch === "'")) { quote = ch; continue; }
    if ((bash && ch === '\\') || (ps && ch === '`') || (!bash && !ps && ch === '^')) { i++; continue; }
    // PowerShell's call operator: a leading `&` is not a background job.
    if (ps && ch === '&' && script[i + 1] !== '&' && script.slice(0, i).trim() === '') continue;
    if (ch === '\n') return 'a new line';
    if (ch === ';') return '";"';
    if (ch === '|') return script[i + 1] === '|' ? '"||"' : '"|"';
    if (ch === '&') {
      if (script[i + 1] === '&') { i++; continue; }
      if (script[i - 1] === '>' || script[i - 1] === '<' || script[i + 1] === '>') continue;
      return '"&"';
    }
  }
  return null;
}
// The line as commands: split at every operator outside quotes, each part as words without their quotes.
function commandSegments(script) {
  const parts = []; let quote = null, now = '';
  for (let i = 0; i < script.length; i++) {
    const ch = script[i];
    if (quote) { if (ch === quote) quote = null; now += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; now += ch; continue; }
    if (ch === '&' || ch === '|' || ch === ';' || ch === '\n') { parts.push(now); now = ''; continue; }
    now += ch;
  }
  parts.push(now);
  return parts.map(p => (p.match(/"[^"]*"|'[^']*'|\S+/g) || []).map(w => w.replace(/^["']|["']$/g, ''))).filter(w => w.length);
}
function noBuildProblem(executable, args, remote) {
  const line = shellLine(executable, args, remote);
  const segments = line ? commandSegments(line.script) : [[executable, ...args]];
  const built = new Set();
  const target = (words, from) => (words.slice(from + 1).find(w => !w.startsWith('-')) || '').toLowerCase();
  for (const words of segments) {
    const at = words.findIndex(w => executableWord(w) === 'dotnet');
    if (at < 0) continue;
    const verb = (words[at + 1] || '').toLowerCase();
    if (verb === 'build' || verb === 'msbuild') { if (!words.includes('--no-build')) built.add(target(words, at + 1)); continue; }
    if (words.includes('--no-build') && !built.has(target(words, at + 1))) {
      return 'The command skips the build (--no-build) and no "dotnet build" of the same project runs before it in this line. Build output is not part of the source tree, so the run may test an old build. Run it without --no-build, or put the build first in the same line.';
    }
  }
  return null;
}
// A path argument (or the value of --opt=path, or a word of a script) that lies in another Git work tree than `toplevel`.
// Tool folders of the workflow itself and node_modules are not checkouts of the code under test.
function otherCheckout(args, cwd, toplevel) {
  const same = (a, b) => lowerPath(a) === lowerPath(b);
  const tools = ['.claude', '.agents', '.codex'].map(d => lowerPath(path.join(os.homedir(), d)));
  const words = new Set();
  for (const a of args) {
    words.add(a);
    if (a.startsWith('-') && a.includes('=')) words.add(a.slice(a.indexOf('=') + 1));
    // 2026-11-18: a script is split at & | ; ( ) too (`cd nested&&node x` holds the word `nested`).
    if (/[\s&|;()]/.test(a)) for (const w of a.match(/"[^"]*"|[^\s&|;()]+/g) || []) words.add(w);
  }
  // 2026-12-11: off Windows a backslash is no path sign for the system, but test tools and scripts read "nested\x.js"
  // as a path; the word is judged in its slash form too, so it cannot point into another work tree unseen.
  if (process.platform !== 'win32') for (const w of [...words]) if (w.includes('\\')) words.add(w.replace(/\\/g, '/'));
  // 2026-11-18: a word with a glob sign is expanded from the command's folder and every match is judged like a path.
  if (typeof fs.globSync === 'function') {
    for (const raw of [...words]) {
      const word = raw.replace(/^["']|["']$/g, '');
      if (!word || word.startsWith('-') || word.includes('://') || !/[*?[{]/.test(word)) continue;
      try {
        let n = 0;
        for (const match of fs.globSync(word.replace(/\\/g, '/'), { cwd, exclude: name => name === 'node_modules' || name === '.git' })) { words.add(path.resolve(cwd, match)); if (++n >= 2000) break; }
      } catch { /* a pattern that is not a glob */ }
    }
  }
  const looked = new Map();
  for (const raw of words) {
    const word = raw.replace(/^["']|["']$/g, '');
    if (!word || word.includes('://')) continue;
    let p;
    // 2026-11-18: every path word is resolved against the command's folder, not only "../" ones, so a nested repository
    // written as a plain relative path ("nested/unit.test.cjs") is judged like the absolute form. A flag is not a path.
    if (word.startsWith('-')) continue;
    p = path.resolve(cwd, word);
    const flat = lowerPath(p);
    if (flat.split('/').includes('node_modules') || tools.some(t => flat === t || flat.startsWith(t + '/'))) continue;
    let dir = p;
    try {
      while (!fs.existsSync(dir)) { const up = path.dirname(dir); if (up === dir) break; dir = up; }
      if (fs.statSync(dir).isFile()) dir = path.dirname(dir);
    } catch { continue; }
    if (!looked.has(dir)) {
      let top = null;
      try { top = fs.realpathSync.native(sourceGit(dir, ['rev-parse', '--show-toplevel'])); } catch { /* not in a work tree */ }
      looked.set(dir, top);
    }
    const top = looked.get(dir);
    if (top && !same(top, toplevel)) return { word, top };
  }
  return null;
}
// The refusal for this run, or null. `remote` is what remoteTarget found.
export function lineProblem(executable, args, cwd, source, remote) {
  const line = shellLine(executable, args, remote);
  if (line) {
    const hiding = hidingOperator(line.script, line.bash, line.ps);
    if (hiding) return `The shell line has ${hiding} outside quotes: the exit code is the last command's, so an earlier failure would not fail this check. Run the check command alone (no pipe, "||", ";" or single "&").`;
    if (executableWord(executable) !== 'ssh' && /(?:^|[\s&|;("'])ssh(?:\.exe)?(?=[\s"'])/i.test(line.script)) return 'An ssh inside another shell line is not bound to the test machine clone. Run ssh as the check command itself.';
  }
  if (executableWord(executable) === 'ssh' && source && !remote) {
    const task = taskOf(source.toplevel);
    return 'An ssh run is not bound to the test machine: sanad.remoteHost and sanad.remoteRepo must be set, the owner must have asked for the second PC in this task (sanad.mjs remote --words "<his words>"), the host must be that machine, and the remote line must "cd /d" into this work folder\'s own folder there' +
      (task ? ` (${task.folder}, or a folder inside it)` : ' (the folder remote-sync.sh names, or a folder inside it)') + ' as its last cd. Otherwise the receipt would only describe this folder.';
  }
  // 2026-11-18: on the test machine a path that leaves the clone runs other code, and the receipt would be bound to the clone.
  if (remote && line) {
    const stray = remoteStray(line.script, remote.repo);
    if (stray) return `The remote line points outside the test machine clone (${stray}); this receipt is bound to ${remote.repo}. Use a path inside the clone.`;
  }
  const build = noBuildProblem(executable, args, remote);
  if (build) return build;
  if (source && executableWord(executable) !== 'ssh') {
    const other = otherCheckout(args, cwd, source.toplevel);
    if (other) return `The command points at another Git work tree (${other.word}, in ${other.top}); this receipt is bound to ${source.toplevel}. Use a path inside this repository.`;
  }
  return null;
}

// A run for the test machine whose spec names this PC's command too (`here`, an executable and its argv), and that stopped
// because the machine's folder could not be read BEFORE the command started (no answer, or no folder yet): that command
// runs here instead (2026-12-06). Any other end of the run (a failure there, other code there, a busy machine) is its
// answer, as before.
export function hereFallback(spec, result) {
  return hereOk(spec) && Boolean(result && result.remote && result.nativeExitCode === null && /^Cannot read the code on the test machine \([^)]*\) before the check\.$/.test(String(result.reason || '')));
}
// The spec's command for this PC (`here`) is a plain command that is not ssh.
function hereOk(spec) {
  const here = spec && spec.here;
  if (!here || typeof here.executable !== 'string' || !here.executable || !Array.isArray(here.args) || here.args.some((a) => typeof a !== 'string')) return false;
  if (here.cwd !== undefined && (typeof here.cwd !== 'string' || !path.isAbsolute(here.cwd))) return false;
  return !/^ssh(?:\.exe)?$/i.test(path.basename(here.executable));
}

// Whether `here` is the very check the ssh line runs there (second-pc-run.mjs sameCheck). `remote`: { host, repo }.
async function sameHere(spec, remote) {
  try { return (await import(new URL('../../../scripts/remote/second-pc-run.mjs', import.meta.url))).sameCheck(spec, remote) === true; } catch { return false; }
}

// 2026-12-16 (owner, family 54): before each run the tool itself chooses where it goes (place-run.mjs placeRun:
// measured load of both PCs, no question, no setting). A spec for the second PC that names this PC's command (`here`)
// runs here when the second PC is busy or does not answer and this PC has room. Returns { spec, placed, fellBack }:
// Round 4 (r4 G1): what runCommand and runChecked refuse before main's first ssh (a bad spec, output inside the repository, a
// tracked submodule, a line problem): such a spec reads no load, so main's refusal still comes before any ssh.
function refusedFirst(input, top, remote) {
  const { executable, args = [], cwd, outputRoot, timeoutMs = 300000 } = input || {};
  if (typeof executable !== 'string' || !Array.isArray(args) || args.some((a) => typeof a !== 'string') || !path.isAbsolute(String(cwd)) || !path.isAbsolute(String(outputRoot)) || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 3600000) return true;
  try {
    let out = path.resolve(outputRoot);
    try { out = fs.realpathSync.native(out); } catch { /* made by the run */ }
    const rel = path.relative(top, out);
    if (rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel))) return true;
    if (/^160000 /m.test(sourceGit(top, ['ls-files', '--stage']))) return true;
    return Boolean(lineProblem(executable, args, cwd, { toplevel: top }, remote));
  } catch { return true; }
}
// `placed` is the one line the run's receipt keeps (null: an ssh spec the check refuses anyway). Round 4 (r4 f5): a spec
// with no `here` reads the load too, and waits while the second PC is busy (this PC has no command for it); `stop`: neither
// PC had room until placeRun's limit, so nothing runs (r4 f4).
export async function placeSpec(input, { say = () => {}, place = placeRun } = {}) {
  let top = '';
  try { top = fs.realpathSync.native(sourceGit(input.cwd, ['rev-parse', '--show-toplevel'])); } catch { /* not a repository */ }
  const ssh = executableWord(input.executable) === 'ssh';
  const remote = ssh && top ? remoteTarget(input.executable, input.args || [], top) : null;
  if (!ssh) { let task = null; try { task = top ? taskOf(top) : null; } catch { task = null; } return { spec: input, placed: `this PC — ${task ? 'the check names no command for the second PC' : 'no second PC for this task'}`, fellBack: false }; }
  if (!remote || refusedFirst(input, top, remote)) return { spec: input, placed: null, fellBack: false };
  // 2026-12-22 (review of 1.6.5): a `here` that is another command than the line's own passed on this PC in place of the check.
  const same = hereOk(input) && await sameHere(input, remote);
  if (hereOk(input) && !same) say(`PLACED: only ${remote.host} can run this check — the command it keeps for this PC (\`here\`) is not the same one`);
  const p = await place({ host: remote.host, sshArgs: remote.sshArgs, windows: /^[A-Za-z]:[\\/]/.test(remote.repo), ssh: input.executable, cwd: top, say, onlyThere: !same });
  if (p.where === 'none') return { spec: input, placed: p.line, fellBack: false, stop: p.why };
  // The name did not answer and a saved address did: the run goes by that address too (second read of PR 118).
  if (p.where === 'there') return { spec: p.address ? { ...input, args: ['-o', `HostName=${p.address}`, ...input.args] } : input, placed: p.line, fellBack: false };
  const spec = { ...input, ...input.here };
  delete spec.here;
  return { spec, placed: p.line, fellBack: true };
}

// `remoteProbe` (a function, so never from a JSON spec) stands in for the test machine in tests.
// 2026-12-12 (owner, PR 2 items 1 and 10, D1: "All checks start together", "one heavy job at a time"): a check that runs on
// this PC (any command but ssh) holds this PC alone (test-machine-lock.mjs THIS_PC) from before it reads the code until it
// ends: it waits while a proof or another test run holds it here, with or without a second PC. Its code is read after the
// wait, so an edit made while it waited is in the run. Every process the command starts inherits the holder. A run on the
// test machine (ssh) holds that machine instead, as before.
export async function runCommand(spec) {
  const { executable, args = [], cwd, outputRoot, timeoutMs = 300000 } = spec || {};
  if (typeof executable !== 'string' || !executable || !Array.isArray(args) || args.some(a => typeof a !== 'string') || !path.isAbsolute(cwd) || !path.isAbsolute(outputRoot)) throw new Error('Use an executable, argv array and absolute cwd/outputRoot.');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 3600000) throw new Error('Timeout must be 1..3600000 ms.');
  // 2026-12-16 (Codex review PR 113, families 11 and 13, round 2): `onHeld` is awaited with the run's command, so the suite
  // and its record are found after this PC is held. A run that may have left a process alive keeps its PC locked itself
  // (runChecked, round 3), before this hold is freed.
  let freeHere = null;
  // 2026-12-22 (owner, 1.6.5 addition U): started by the round beside the whole proof: with its part of the cores handed to
  // its runner for certain, it does not wait for that proof; else it leaves the pair and waits its turn, as before.
  const pair = besidePair(), counted = pair ? besideCount(spec, pair.n) : null;
  if (pair && !counted) {
    leavePair();
    if (typeof spec.note === 'function') spec.note('BESIDE: no — this command takes no worker count Sanad knows for certain where it runs, so it takes its turn after the whole proof');
  }
  if (counted) spec = { ...spec, timeoutMs: Math.min(3600000, timeoutMs * 2) };   // on a part of the cores it takes longer
  try {
    if (executableWord(executable) === 'ssh') return await runChecked(spec, null, null, false, counted);
    freeHere = await holdTestMachine(THIS_PC, 'check', 'evidence', { alone: true });
    if (freeHere && typeof spec.onHeld === 'function') { try { await spec.onHeld({ executable, args, cwd }); } catch { /* a record never fails the check */ } }
    return await runChecked(spec, freeHere ? null : 'This PC stayed busy with another heavy job (a proof or a test run), so this check did not start beside it. Run it again when that job ends.', freeHere ? holdHere(spec) : null, Boolean(freeHere), counted);
  } finally { if (freeHere) freeHere(); }
}

/**
 * The arguments of a spec's command with `workers` as its worker count, handed for certain (cores.mjs workerArgs): { args,
 * runner, flag, workers }, or null when the command takes none for certain. An ssh spec: the last command of its remote line
 * (lastCommand); a `node` there takes none, since the Node of that PC is not known here. The words are put in place, so the
 * rest of the line stays as it was written. 2026-12-22 (owner, 1.6.5 addition U): the round asks it before it pairs a suite
 * with the whole proof, and the run itself again.
 */
export function besideCount(spec, workers) {
  const { executable, args } = spec || {};
  if (typeof executable !== 'string' || !Array.isArray(args) || args.some((a) => typeof a !== 'string')) return null;
  const answer = (w, next) => (w.flag || w.kept ? { args: next, runner: w.runner, flag: w.flag, workers } : null);
  if (executableWord(executable) !== 'ssh') {
    // Windows starts npx through its own script (specs.mjs): counted as the npx line it is.
    const npx = executableWord(executable) === 'node' && /(?:^|\/)npx-cli\.js$/i.test(String(args[0] || '').replace(/\\/g, '/'));
    const w = workerArgs([npx ? 'npx' : executable, ...args.slice(npx ? 1 : 0)], workers);
    return answer(w, [...(npx ? [args[0]] : []), ...w.argv.slice(1)]);
  }
  const line = String(args[args.length - 1] || ''), last = lastCommand(line);
  if (!last || !last.words.length || line.slice(last.start, last.end).includes("'") || executableWord(last.words[0]) === 'node') return null;
  const w = workerArgs(last.words, workers);
  if (!w.flag) return answer(w, args);
  const at = w.argv.findIndex((word, i) => word !== last.words[i]);
  // One word put in after the word before it, or one word of the command itself changed.
  const [from, to, text] = w.argv.length > last.words.length ? [last.spans[at - 1][1], last.spans[at - 1][1], ` ${w.argv[at]}`] : [...last.spans[at], w.argv[at]];
  return answer(w, [...args.slice(0, -1), line.slice(0, from) + text + line.slice(to)]);
}

// 2026-12-15 (owner, 1.5.0 items 31, 33 and 34): "Item 31 on one PC: the full suite runs in the background on this PC, under
// the same limit and lock ... It never runs beside another heavy job." A check that runs on this PC is held to this PC's
// core limit (cores.mjs holdToLimit), as the round and the proof are, once it holds the lock: a suite started on its own
// (in the background, not inside a held round) no longer takes every core. Inside a held round it costs nothing ('already',
// and no line: the round said it). macOS: background priority; under the memory floor, one worker (items 33, 34). With the
// second PC asked for in this task, nothing changes here, unless this run fell back to this PC (`fellBack`, the CLI).
// The hold's lines go to `note`. Returns the hold, or null.
function holdHere({ cwd, note, fellBack }) {
  try {
    let top = cwd;
    try { top = fs.realpathSync.native(sourceGit(cwd, ['rev-parse', '--show-toplevel'])); } catch { /* not a repository: this PC */ }
    let host = '';
    try { const task = taskOf(top); host = task ? task.host : ''; } catch { host = ''; }
    const h = holdToLimit({ cwd, host, here: Boolean(fellBack) && Boolean(host) });
    const line = h.held === 'already' && h.nice === undefined && !(h.memory && h.memory.low) ? '' : heldLine(h, 'this check');
    if (line && typeof note === 'function') for (const l of line.split('\n')) { try { note(l); } catch { /* a note never fails the check */ } }
    return h;
  } catch { return null; }
}

// 2026-12-15 (owner, 1.5.0 item 37): "before every run on the second PC, the tool checks that the services this task started
// are up, starts the stopped ones, and holds them for the length of the run, by itself. A run never starts against a
// stopped service; if a service cannot be started, the run is not started and one line says which service and why."
// Before a run bound to the test machine (remoteTarget), scripts/remote/remote-services.sh runs in this work folder with
// the run's time limit plus 10 minutes as its hold. Returns '' (go on; its lines go to `note`), or the one
// "REMOTE SERVICES: … the run was not started" line: the caller then starts nothing and writes no receipt. A task that
// started no service there costs no process at all. `script`: tests hand in their own stand-in.
// 2026-12-16 (Codex review PR 113, family 16, B8): a record that could not be read was taken as "started nothing" and the
// run went on unchecked. The services are now asked of `remote-services.mjs list <work folder>` (`list`: tests hand in a
// stand-in), and only three answers are read: none (exit 0, no label) goes on; labels (exit 0, one plain label a line)
// run the check script and go on only on its exit 0; anything else (another exit, a line that is no label, no answer)
// is not sure: the run is refused with one `REMOTE SERVICES: … could not be checked; the run was not started` line.
// Round 3: `want` ({ notes, startedAt, host }), the task the run was bound to (read before the wait for the machine): the
// services are asked as `names <work folder> <notes> <startedAt> <host>`, which answers only for that very task, so a task
// that took the folder's pointer during the wait is "not sure" (refused), never "no services".
const SERVICES_SCRIPT = fileURLToPath(new URL('../../../scripts/remote/remote-services.sh', import.meta.url));
const SERVICES_LIST = fileURLToPath(new URL('../../../scripts/remote/remote-services.mjs', import.meta.url));
export async function remoteServicesStop(top, { timeoutMs = 300000, note, script = SERVICES_SCRIPT, list = SERVICES_LIST, want = null } = {}) {
  // 2026-12-16 (family 16, round 2): only second-pc.mjs binds a run there, so a missing list is no answer: refused.
  if (!fs.existsSync(list)) return 'REMOTE SERVICES: the services this task started on the second PC could not be checked — remote-services.mjs is not beside second-pc.mjs; the run was not started';
  const asked = spawnSync(process.execPath, [list, ...(want ? ['names', top, want.notes, want.startedAt, want.host] : ['list', top])], { cwd: top, encoding: 'utf8', windowsHide: true, timeout: 60000 });
  const said = String(asked.stdout || '').split(/\r?\n/).map((l) => l.trim().split(' ')[0]).filter(Boolean);
  if (asked.status !== 0 || asked.error || said.some((l) => !/^[A-Za-z0-9][\w.-]*$/.test(l))) {
    const why = asked.error ? asked.error.code || asked.error.message : asked.status !== 0 ? `remote-services.mjs list ended with exit ${asked.status}` : 'remote-services.mjs list named no plain service';
    return `REMOTE SERVICES: the services this task started on the second PC could not be checked — ${why}; the run was not started`;
  }
  const labels = said;
  if (!labels.length) return '';
  // Git's tools (git-bash.mjs) go first on PATH only when PATH lacks them, so a PATH that already names them keeps its order.
  let bash;
  try { bash = gitBash(); } catch (error) { return `REMOTE SERVICES: ${labels.join(', ')} could not be checked — ${error.message}; the run was not started`; }
  const { exe, tools } = bash;
  const env = { ...process.env };
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  const same = (p) => path.resolve(p).toLowerCase() === path.resolve(tools).toLowerCase();
  if (tools && !String(env[key] || '').split(path.delimiter).some((p) => p && same(p))) env[key] = tools + path.delimiter + (env[key] || '');
  const minutes = Math.ceil(timeoutMs / 60000) + 10;
  // Round 4: the bound task goes to the script too, so the services held are that task's, never the pointer's of now.
  const bound = want && want.notes && want.startedAt ? ['--task', want.notes, want.startedAt] : [];
  const r = spawnSync(exe, [script, '--hold', String(minutes), ...bound], { cwd: top, env, encoding: 'utf8', windowsHide: true, timeout: 20 * 60 * 1000 });
  const lines = String(r.stdout || '').split(/\r?\n/).filter((l) => /^REMOTE SERVICES: /.test(l));
  if (r.status === 0) { for (const l of lines) { try { if (typeof note === 'function') note(l); } catch { /* a note never fails the check */ } } return ''; }
  return lines.find((l) => /; the run was not started$/.test(l))
    || `REMOTE SERVICES: ${labels.join(', ')} could not be checked — ${r.error ? r.error.code || r.error.message : `remote-services.sh ended with exit ${r.status}`}; the run was not started`;
}

// One check, once this PC is held (or the run goes to the test machine). `busy`: the reason this PC could not be held.
// `cores`: this PC's core hold (holdHere), whose `workers` the runner gets as its worker count (item 33/34), or null.
// 2026-12-16 (Codex review PR 113, family 13): `onAccepted({ runId, held })` (a function, so never from a JSON spec; the
// suite's record, wait-job.mjs suiteRecorder) once the check accepted the run, right before its command starts; `held`
// (heldHere): this run holds this PC. Only then may the record be written, never for a spec the check refuses. Round 3:
// it answers whether this run is the task's full suite (whatever its record write did). Such a run that ends on its own
// with exit 0 while the tree Sanad read at its end differs from the one at its start is "stale" (stale-run.mjs runs it
// again); `runTemp` (stale-run.mjs runFresh) is then its own temp folder. Other runs: as before.
// 2026-12-16 (owner, family 54): `placed`, the CLI's placeSpec line (where this run went and why), is kept in the receipt.
// 2026-12-17 (owner, item A after 1.6.0): "If a receipt cannot be saved, the run says so at once, in one line, with the
// command that fixes it. Never at push or PR time." A write of the run's own record (its folder, metadata.json) that
// fails stops the run with one RECEIPT NOT SAVED error; the command line adds the fix and the command to run again.
const RECEIPT_NOT_SAVED = 'RECEIPT NOT SAVED';
function saving(where, write) {
  try { return write(); } catch (error) {
    throw Object.assign(new Error(`${RECEIPT_NOT_SAVED}: ${where} cannot be written (${(error && error.code) || 'error'}); this run cannot count`), { receiptNotSaved: true });
  }
}
async function runChecked({ executable, args = [], cwd, outputRoot, timeoutMs = 300000, maxBytes, secrets = [], remoteProbe, note, runTemp, onAccepted, placed }, busy, cores = null, heldHere = false, counted = null) {
  saving(outputRoot, () => fs.mkdirSync(outputRoot, { recursive: true }));
  let source = null, sourceFailure = null, toplevel;
  try { toplevel = fs.realpathSync.native(sourceGit(cwd, ['rev-parse', '--show-toplevel'])); }
  catch { sourceFailure = 'Cannot bind source: cwd is not an accessible Git repository.'; }
  if (toplevel) {
    const relative = path.relative(toplevel, fs.realpathSync.native(outputRoot));
    if (relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))) throw new Error('Evidence output must be outside the source repository.');
    try { source = { toplevel, treeBefore: sourceTree(toplevel), treeAfter: null }; }
    catch (error) {
      // 2026-11-18: the reason names git's own first error line (and the submodule path), not only the step.
      const detail = String((error && error.stderr) || (error && error.message) || '').split(/\r?\n/).map(l => l.trim()).find(Boolean) || '';
      sourceFailure = 'Cannot capture the Git source tree before verification.' + (detail ? ' ' + redactCommand(detail, secrets).slice(0, 300) : '');
    }
    // 2026-11-18: the receipt covers untracked files too, but the push guard compares it with the COMMITTED tree, so
    // one stray untracked file made it never match, with nothing saying why. Name them (count, first three) before the
    // command starts; a folder that is its own repository is left out of the checked source and named too.
    if (source) {
      try {
        const { nested, files } = untrackedInfo(toplevel);
        const say = line => { if (typeof note === 'function') { try { note(redactCommand(line, secrets)); } catch { /* a note never fails the check */ } } };
        if (files.length) {
          source.untracked = { count: files.length, first: files.slice(0, 3) };
          say(`NOTE: ${files.length} untracked file${files.length === 1 ? ' is' : 's are'} in the checked source (${files.slice(0, 3).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''}). A commit that leaves ${files.length === 1 ? 'it' : 'them'} out will not match this receipt: commit ${files.length === 1 ? 'it' : 'them'} or move ${files.length === 1 ? 'it' : 'them'} out first.`);
        }
        if (nested.length) {
          source.nestedRepos = nested;
          say(`NOTE: left out of the checked source (each is its own Git repository): ${nested.join(', ')}`);
        }
      } catch { /* no note */ }
    }
  }
  const runDir = saving(outputRoot, () => fs.mkdtempSync(path.join(outputRoot, 'check-')));
  const stdout = evidenceLog(path.join(runDir, 'stdout.log'), { maxBytes, secrets });
  const stderr = evidenceLog(path.join(runDir, 'stderr.log'), { maxBytes, secrets });
  const receipt = { runId: crypto.randomUUID(), executable: redactCommand(executable, secrets), args: args.map(a => redactCommand(a, secrets)), cwd: fs.realpathSync.native(cwd), source, ...(typeof placed === 'string' && placed ? { placed } : {}), startedAt: new Date().toISOString(), status: 'running' };
  saving(runDir, () => fs.writeFileSync(path.join(runDir, 'metadata.json'), JSON.stringify(receipt, null, 2)));
  // 2026-12-16 (family 17, round 3): the source lock is taken right before the command starts (below), so its time counts
  // from the command's start, never from the waits and the services before it.
  let lock = null;
  // A local Node run (node, npm, npx, pnpm, yarn) gets its own NODE_V8_COVERAGE folder: what each test file loaded, as V8
  // resolved it. Passed on an unchanged tree, it is kept as that tree's load record; the folder goes either way.
  let loads = '';
  // The test machine, once held (below): freed after the last look there, and in `finally` on any other way out.
  let freeMachine = () => {};
  // The one connection of a run on the test machine (bound-run.mjs openBound), or null: closed in `finally` when not used.
  let bound = null;
  try {
    const remote = source && !sourceFailure ? remoteTarget(executable, args, source.toplevel) : null;
    // `before`: the look before the run also asks whether the raise tool is there (1.6.4 item 8).
    const askRemote = async (before = false) => (typeof remoteProbe === 'function' ? remoteProbe : probeRemote)(remote, executable, before);
    let raiseThere = false;
    const refuse = reason => {
      stdout.close(); stderr.close();
      Object.assign(receipt, { completedAt: new Date().toISOString(), nativeExitCode: null, signal: null, reason, status: 'failed',
        stdoutBytes: 0, stderrBytes: 0, stdout: path.join(runDir, 'stdout.log'), stderr: path.join(runDir, 'stderr.log') });
      // Codex review round 1 of PR 2 (note 14): a refused check's record that cannot be saved is said as every other one.
      saving(runDir, () => fs.writeFileSync(path.join(runDir, 'metadata.json'), JSON.stringify(receipt, null, 2)));
      return { ...receipt, runDir };
    };
    // A source that could not be bound already fails the receipt: only a bound run is read for these lines.
    const problem = source && !sourceFailure ? lineProblem(executable, args, cwd, source, remote) : null;
    if (problem) return refuse(redactCommand(problem, secrets));
    // 2026-12-12 (Codex review PR 109 F9): with a source that could not be bound (a tracked submodule, no repository) the
    // lines above were skipped, so the owner's ask for the second PC was never checked, and ssh still started. An ssh run,
    // or ssh inside a shell line, is refused before it starts; any other command runs and its receipt fails as before.
    if (!source || sourceFailure) {
      const line = shellLine(executable, args, null);
      if (executableWord(executable) === 'ssh' || (line && /(?:^|[\s&|;("'])ssh(?:\.exe)?(?=[\s"'])/i.test(line.script))) {
        return refuse(redactCommand(`${sourceFailure || 'Cannot bind source.'} An ssh run is not started when the source cannot be bound: the owner's ask for the second PC and the folder there cannot be checked.`, secrets));
      }
    }
    if (busy) return refuse(busy);
    const tell = (line) => { if (typeof note === 'function') { try { note(redactCommand(line, secrets)); } catch { /* a note never fails the check */ } } };
    // 2026-11-25 (owner, test 4: a command on the test machine ran its own Node 26, not the pinned Node 20): the pinned
    // Node's folder (sanad.remoteNode) goes first on the path of the remote line, so `node`, `npm` and every program the
    // suite starts find it first. No new refusal: a folder with a sign the shell reads is left off, and said. The receipt
    // keeps the command as the spec wrote it.
    // 2026-12-22 (1.6.5 addition U): beside the whole proof it runs with its part of the cores (`counted`); the receipt keeps
    // the command as the spec wrote it, and names the words added.
    const own = counted ? counted.args : args;
    if (counted) {
      tell(`BESIDE: this check runs beside the whole proof of the same round, on its part of the cores: ${counted.flag || `its own worker count, not above ${counted.workers}`}`);
      if (counted.flag) receipt.workerCount = { workers: counted.workers, runner: counted.runner, flag: counted.flag };
    }
    let runArgs = remote ? withPinnedNode(own, remote, configValue(source.toplevel, 'sanad.remoteNode'), tell) : own;
    // 2026-11-22 (owner): never beside a proof on the test machine (its sync and its copies); held to the last look.
    if (remote) {
      // 2026-12-16 (family 16, round 3): the task this run is bound to, read before the wait (remoteServicesStop `want`).
      let want = null;
      try { const notes = taskDirOf(source.toplevel); const t = notes ? readTask(notes) : null; want = t ? { notes, startedAt: String(t.startedAt || ''), host: remote.host } : null; }
      catch { want = { notes: '', startedAt: '', host: remote.host }; }   // not sure: the services answer "not sure"
      const held = await holdTestMachine(remote.host, 'check', 'evidence');
      if (!held) return refuse(`The test machine (${remote.host}) stayed busy with a proof, so this check did not start beside it. Run it again when the proof ends.`);
      freeMachine = held;
      // 2026-12-15 (owner, 1.5.0 item 37): the services this task started there are up and held (remoteServicesStop), or
      // the run stops here with one line and no receipt (its own folder removed). 2026-12-16 (family 17, round 2): asked
      // once the wait for the machine is over, so the hold covers the run, never the wait.
      const stop = await remoteServicesStop(source.toplevel, { timeoutMs, note, want });
      if (stop) {
        freeMachine(); stdout.close(); stderr.close();
        try { fs.rmSync(runDir, { recursive: true, force: true }); } catch { /* an empty run folder of this run */ }
        return { status: 'stopped', servicesStop: stop, reason: stop, nativeExitCode: null, remote: { host: remote.host, repo: remote.repo } };
      }
      receipt.remote = { host: remote.host, repo: remote.repo, treeBefore: null, treeAfter: null };
      let refused = null;
      try {
        // 2026-12-22 (third review of 1.6.5): in a test run a real ssh is never started; it counts as a PC that gave no answer.
        if (realSshInTest({ ssh: executable, cwd })) throw new Error('a test run never reaches the real second PC');
        // 2026-12-22 (owner, 1.6.5 addition): "evidence.mjs reads the tree before, runs, and reads the tree after in as few
        // connections as possible. Every check stays". One connection (bound-run.mjs) answers with the tree there and then
        // waits: the line starts there only after `go` below. A clone without that tool is asked and run as before.
        if (typeof remoteProbe !== 'function' && !/["&|<>^%\r\n]/.test(remote.repo)) {
          bound = await openBound({ ssh: executable, head: remote.sshArgs, node: remote.node, project: remote.project, folder: remote.repo,
            line: runArgs.slice(remote.sshArgs.length).join(' '), cwd, stop: stopTree, own: OWN_GROUP ? { detached: true } : {} });
          if (bound && bound.before.error) throw Object.assign(new Error('The folder there cannot be read.'), { answered: true });
        }
        const there = bound ? bound.before : await askRemote(true);
        receipt.remote.treeBefore = there.tree;
        // Only a probe that says the tool is there raises the run; one that does not say (a stand-in) runs it as written.
        raiseThere = there.raise === true;
        if (there.dirty) refused = `The folder on the test machine (${remote.host}) has changed files that are not part of this code. Clean it there, then run remote-sync.sh and the check again.`;
        else if (there.tree !== source.treeBefore) refused = `The test machine holds other code (tree ${String(there.tree).slice(0, 12)}; this folder is ${source.treeBefore.slice(0, 12)}). Run remote-sync.sh, then the check again.`;
      } catch (e) { refused = e && e.answered ? `The test machine (${remote.host}) answers, but its folder for this task cannot be read, so the check did not start there or here. Run remote-sync.sh, then the check again.` : `Cannot read the code on the test machine (${remote.host}) before the check.`; }
      // The spec's words mask the reason as below; the host's name says which PC has no Git Bash.
      if (!refused && bound && bound.before.bash) refused = redactCommand(String(bound.before.bash).replace(/^NO GIT BASH: /, `NO GIT BASH: on ${remote.host}, `), secrets);
      if (refused) { if (bound) await bound.close(); freeMachine(); return refuse(refused); }
    }
    if (runArgs !== own) receipt.remote.pinnedNodeFirst = true;
    // 2026-12-18 (owner): a check that names bash runs in Git's own bash, here (win-job.mjs bashFirst) and on a Windows
    // second PC (bashThere, or bound-run.mjs there); with none there the check does not start and one line says so.
    if (!remote) { try { bashFirst({ argv: [executable, ...args] }); } catch (error) { return refuse(error.message); } }
    else if (bound) receipt.remote.raised = true;   // bound-run.mjs runs the line there as raised-run.mjs does
    else if (/^[A-Za-z]:[\\/]/.test(remote.repo)) {
      const head = remote.sshArgs, line = runArgs.slice(head.length).join(' ');
      const there = await bashThere(line, { ssh: executable, head });
      // No answer: the same reason as above, so the spec's command for this PC may run instead (hereFallback).
      if (there.why || there.lost) { freeMachine(); return refuse(there.why ? redactCommand(there.why, secrets) : `Cannot read the code on the test machine (${remote.host}) before the check.`); }
      if (there.line !== line) runArgs = [...head, there.line];
      // 2026-12-20 (owner, 1.6.4 item 8): "Start each pc2 job with its whole process tree at above-normal priority." The
      // line runs there through raised-run.mjs (the job box with every process in it raised, no other process touched).
      // The receipt keeps the command as the spec wrote it, and says the run was raised.
      // A clone where the tool is not (remote-sync.sh of an older Sanad, or a copy that could not be checked) runs the
      // line as before, at normal priority, and one line says so.
      const plainLine = runArgs.slice(head.length).join(' ');
      const raised = raiseThere ? raisedLine(plainLine, { node: remote.node, project: remote.project }) : plainLine;
      if (raised !== plainLine) { runArgs = [...head, raised]; receipt.remote.raised = true; }
      else if (raisedTool(remote.project)) tell(`PRIORITY: normal on ${remote.host} — ${raiseThere ? 'the line is too long to be raised' : 'its raise tool (raised-run.mjs) is not there; remote-sync.sh copies it'}`);
    }
    // 2026-12-15 (owner, 1.5.0 items 33 and 34): on macOS, and on any system under the memory floor, the runner gets the
    // worker count (cores.mjs workerArgs; one line says what was applied). The receipt keeps the command as the spec wrote
    // it, and names the words added. Windows and Linux above the floor: no count is handed, as before.
    if (!remote && cores && cores.workers) {
      const plan = workerArgs([executable, ...runArgs], cores.workers, { held: cores.held });
      tell(plan.line);
      if (plan.flag) { runArgs = plan.argv.slice(1); receipt.workerCount = { workers: cores.workers, runner: plan.runner, flag: plan.flag }; }
    }
    // 2026-12-12 (owner, PR 110: the npm spawn bug on Windows): a .cmd or .bat (npm, npx, pnpm, yarn) starts through
    // cmd.exe there (win-command.mjs); an .exe and every other platform start as before.
    // 2026-12-15 (owner, 1.5.0 item 46, the addition): the task's full suite gets a temp folder of its own for each run
    // (`runTemp`, from stale-run.mjs runFresh: TMPDIR, TEMP and TMP name it), removed with that folder before the next run
    // starts. Every other run keeps this process's own temp folder, as before.
    let suite = false;
    if (!remote && typeof onAccepted === 'function') { try { suite = onAccepted({ runId: receipt.runId, held: Boolean(heldHere) }) === true; } catch { suite = false; } }
    const ownTemp = suite && typeof runTemp === 'string' && path.isAbsolute(runTemp) && fs.existsSync(runTemp);
    // Round 4 (r4 f1): a run that picks tests (a name filter) keeps no record: its skipped tests loaded nothing.
    if (!remote && source && !sourceFailure && !process.env.NODE_V8_COVERAGE && /^(?:node|npm|npx|pnpm|yarn)$/.test(executableWord(executable)) && !picksTests(args)) { try { loads = loadsFolder(); } catch { loads = ''; } }
    const childEnv = ownTemp || loads ? { ...process.env, ...(ownTemp ? { TMPDIR: runTemp, TEMP: runTemp, TMP: runTemp } : {}), ...(loads ? { NODE_V8_COVERAGE: loads } : {}) } : undefined;
    lock = source ? takeLock(receipt, timeoutMs) : null;
    // 2026-12-16 (Codex review PR 113, family 11): on macOS and Linux the command leads its own process group (stopTree).
    // 2026-12-17 (owner, item 1 after 1.6.0): on Windows it starts in a job box (win-job.mjs): what it leaves behind ends
    // with it, at a normal end too; stopTree stops the box's wrapper by its process id.
    // The one connection is open already (`bound`): its line starts there at `go` below.
    const child = bound ? bound.child : spawnInJob([executable, ...runArgs], { cwd, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], ...(OWN_GROUP ? { detached: true } : {}), ...(childEnv ? { env: childEnv } : {}) });
    let failure = null, fallback, stopping = null;
    let finish;
    const abort = reason => {
      if (failure) return;
      failure = reason; stopping = stopTree(child);
      fallback = setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); child.unref(); finish({ code: null, signal: 'TIMEOUT' }); }, 6000);
    };
    const cancel = () => abort('Cancelled');
    process.once('SIGINT', cancel); process.once('SIGTERM', cancel);
    const into = log => data => { try { log.write(data); } catch (error) { abort(error.message); } };
    let timer = setTimeout(() => abort('Timed out'), timeoutMs);
    const terminal = await new Promise(resolve => {
      finish = resolve;
      if (bound) {
        bound.ended.then(resolve);
        // The run's time limit counts the run alone, as before: the look at the tree after has its own 30 s.
        bound.go({ out: into(stdout), err: into(stderr), end: () => { clearTimeout(timer); timer = setTimeout(() => abort(`Cannot read the code on the test machine (${remote.host}) after the check.`), 30000); } });
        return;
      }
      child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
      child.stdout.on('data', into(stdout)); child.stderr.on('data', into(stderr));
      child.once('error', error => { failure = 'Could not start process: ' + error.code; resolve({ code: null, signal: null }); });
      child.once('close', (code, signal) => resolve({ code, signal }));
    });
    clearTimeout(timer); clearTimeout(fallback);
    process.removeListener('SIGINT', cancel); process.removeListener('SIGTERM', cancel);
    stdout.close(); stderr.close();
    const gone = terminal.signal !== 'TIMEOUT' && await treeGone(child, stopping);
    const id8 = receipt.runId.slice(0, 8);
    // 2026-12-16 (family 11, round 3): a process that may still be alive keeps the PC it ran on locked by a kept lock file
    // naming its pid and group, written before anything else can fail; heavy jobs there wait, and Sanad releases it itself
    // once none of them is alive. A file that cannot be written: this check keeps its hold until they end.
    if (!gone) {
      const left = { pids: [child.pid], groups: OWN_GROUP ? [child.pid] : [], reason: `run ${receipt.runId}` }, host = remote ? remote.host : THIS_PC;
      const kept = keepLocked(host, left);
      tell(`LOCK KEPT: ${kept ? kept.replace(/\\/g, '/') : `no file could be written, so this check holds ${host === THIS_PC ? 'this PC' : host} until they end`} — process ${child.pid}${OWN_GROUP ? ' and its group' : ''} of run ${id8} may still be alive; heavy jobs there wait, and Sanad releases the lock itself once none of them is alive`);
      if (!kept) while (leftAlive(left)) await sleepMs(1000);
    } else if (stopping) tell(`LEFTOVERS: run ${id8} — its command was stopped (${OWN_GROUP ? 'its process group is empty; a process moved out of that group cannot be seen' : 'taskkill stopped its job box by process id, and every process the run started ended with it, unless a JOB line in its log says the box was not available'})`);
    if (source) {
      try {
        if (fs.realpathSync.native(sourceGit(cwd, ['rev-parse', '--show-toplevel'])) !== source.toplevel) throw new Error('Repository changed.');
        source.treeAfter = sourceTree(source.toplevel);
        if (source.treeBefore !== source.treeAfter) sourceFailure = STALE_SOURCE_CHANGED;
      } catch { sourceFailure = 'Cannot capture the Git source tree after verification.'; }
    }
    // Another task's sync during this run changed the code under it: the result is not for this code.
    // 2026-11-17 (audit: remote proof accepts tracked source changes during verification): this last look also
    // returned the clone's changed files, and nothing read them. A tracked file changed there during the run
    // leaves the committed tree as it was, so the run still "passed" for code nobody committed. Changed files
    // there now fail the receipt. The older reasons keep their place: this one is only for a run that had none.
    if (remote) {
      try {
        // A run in one connection brings this look with it. When its answer is not complete (a lost connection, a stopped
        // run, an answer cut, repeated or not agreeing with the exit code), the look is asked again only for the record:
        // that run never passes (below).
        const there = terminal.after || await askRemote();
        receipt.remote.treeAfter = there.tree;
        if (there.tree !== source.treeBefore) sourceFailure ||= 'The code on the test machine changed while the command was running (another task put its code there). Run remote-sync.sh and the check again.';
        else if (there.dirty) {
          const paths = redact(changedPaths(there.dirty), secrets);
          sourceFailure ||= `The code on the test machine (${remote.host}) has uncommitted changes after the check${paths ? ': ' + paths : ''}. They were not there before the run, so the result is not for this code. Clean the folder there, then run remote-sync.sh and the check again.`;
        }
      } catch { sourceFailure ||= `Cannot read the code on the test machine (${remote.host}) after the check.`; }
      if (bound && !terminal.after) sourceFailure ||= `Cannot read the code on the test machine (${remote.host}) after the check${terminal.why ? `: ${terminal.why}` : ''}. Run the check again.`;
    }
    // 2026-12-15 (owner, 1.5.0 item 46): a stale run is neither passed nor failed (stale-run.mjs runs it again). Round 3:
    // only the task's suite whose command ended on its own with exit 0, every process taken as ended, and both trees read
    // by Sanad and different. Anything else is the plain result; a tree not read at the end fails.
    const stale = suite && gone && !failure && terminal.code === 0 && terminal.signal === null && sourceFailure === STALE_SOURCE_CHANGED;
    freeMachine();
    failure ||= sourceFailure;
    if (!gone) failure = failure ? `${failure} ${LEFT_ALIVE}` : LEFT_ALIVE;
    // 1.6.4 item 8: the box there says when Windows refused its priority (win-job.mjs): the receipt then claims none.
    if (receipt.remote && receipt.remote.raised) {
      let log = '';
      try { log = fs.readFileSync(path.join(runDir, 'stderr.log'), 'utf8'); } catch { /* no log: as set at the start */ }
      const refusedLine = /^PRIORITY: normal - Windows refused .*$/m.exec(log);
      if (/^JOB: no job box for this run\b/m.test(log)) receipt.remote.raised = false;   // nothing ran, so nothing was raised
      if (refusedLine) { receipt.remote.raised = false; tell(`${refusedLine[0].trim()} on ${remote.host}`); }
    }
    Object.assign(receipt, { completedAt: new Date().toISOString(), nativeExitCode: terminal.code, signal: terminal.signal, reason: failure,
      status: stale ? STALE_KIND : !failure && terminal.code === 0 ? 'passed' : 'failed', stdoutBytes: stdout.bytes, stderrBytes: stderr.bytes,
      stdout: path.join(runDir, 'stdout.log'), stderr: path.join(runDir, 'stderr.log') });
    saving(runDir, () => fs.writeFileSync(path.join(runDir, 'metadata.json'), JSON.stringify(receipt, null, 2)));
    if (loads && receipt.status === 'passed') {
      const line = saveLoads(source.toplevel, loads, source.treeBefore, 0);
      if (!/holds no readable record/.test(line)) tell(line);   // a Node run that ran no test file says nothing
    }
    return { ...receipt, runDir, ...(gone ? {} : { leftAlive: true }) };
  } finally {
    if (loads) { try { fs.rmSync(loads, { recursive: true, force: true }); } catch { /* a temp folder of this run */ } }
    if (bound) await bound.close();   // ended already, or never started: nothing runs there without `go`
    freeMachine();
    if (lock) { lock.stop(); try { fs.rmSync(lock.file, { force: true }); } catch { /* a stale lock expires on its own */ } }
  }
}

export async function assertHttp({ url, expectedStatus, options = {}, expectedCode, codePath = 'code', assertState, timeoutMs = 10000, maxBytes = 1024 * 1024 }) {
  const parsed = new URL(url);
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error('Use an explicit HTTP(S) URL without credentials.');
  if (!Number.isInteger(expectedStatus) || expectedStatus < 100 || expectedStatus > 599) throw new Error('An expected HTTP status is required.');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300000 || !Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > 8 * 1024 * 1024) throw new Error('Invalid HTTP evidence bounds.');
  if (assertState !== undefined && typeof assertState !== 'function') throw new Error('State assertion must be an async function.');
  const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
  const response = await fetch(parsed, { ...options, redirect: 'error', signal });
  let bytes = 0; const chunks = [];
  try {
    for await (const chunk of response.body || []) { bytes += chunk.length; if (bytes > maxBytes) throw new Error('HTTP body exceeds evidence bound.'); chunks.push(chunk); }
  } catch (error) { throw new Error('HTTP transport/body failed: ' + error.message); }
  assert.equal(response.status, expectedStatus, `HTTP status: expected ${expectedStatus}, received ${response.status}`);
  const body = Buffer.concat(chunks).toString('utf8');
  let json;
  if (expectedCode !== undefined) {
    assert.match(response.headers.get('content-type') || '', /\bapplication\/(?:[\w.-]+\+)?json\b/i, 'Expected a JSON response for the API code assertion');
    json = JSON.parse(body);
    assert.equal(codePath.split('.').reduce((v, key) => v?.[key], json), expectedCode, 'Unexpected API error code');
  }
  if (assertState) assert.notEqual(await assertState({ status: response.status, body, json }), false, 'Persisted state assertion returned false');
  return { status: response.status, bytes, code: expectedCode, stateChecked: !!assertState };
}

export async function withCleanup(action, cleanup) {
  let value, failure, failed = false;
  try { value = await action(); } catch (error) { failure = error; failed = true; }
  try { await cleanup(); } catch (error) { if (failed) throw new AggregateError([failure, error], 'Probe and cleanup both failed'); throw error; }
  if (failed) throw failure;
  return value;
}

// 2026-11-14: the only failure of a 1759-test Vitest suite was "Test timed out in 5000ms." in a slow test file
// the task never touched; writing its rerun spec and the CHECK RETIRED line by hand cost minutes. When the
// check failed, every failing test failed by its test timeout (run-summary.mjs timeoutFailures), and no
// failing test file nor the source file it is named after is changed by this task, the CLI writes
// `<spec>-rerun-timeouts.json` (only those files, a 60 s test timeout) and prints the ready CHECK RETIRED
// line. Anything unsure offers nothing: a missed offer costs a hand-written rerun, a wrong one hides a failure.
const RERUN_SUFFIX = '-rerun-timeouts';
const RERUN_TIMEOUT = '--testTimeout=60000';
// Words that change which tests run, stop the run at a failure, let an empty run pass, or set a timeout
// already: offer nothing.
const RERUN_UNSAFE = /^(?:--(?:passWithNoTests|changed|related|findRelatedTests|onlyChanged|changedSince|lastCommit|listTests|shard|testTimeout|bail)\b.*|-o|-b|related|bench|list)$/;

// This task's files: those that differ between the merge base of HEAD with origin/<git config
// sanad.integration, default staging> and the working tree, untracked ones included; and every tracked
// file. null when git or that base is missing.
function taskFiles(toplevel, named = '') {
  try {
    const base = sourceGit(toplevel, ['merge-base', 'HEAD', named || 'origin/' + (configValue(toplevel, 'sanad.integration') || 'staging')]);
    if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(base)) return null;
    const list = args => sourceGit(toplevel, args).split('\0').filter(Boolean);
    return { base, changed: [...list(['diff', '--name-only', '--no-renames', '-z', base, '--']), ...list(['ls-files', '--others', '--exclude-standard', '-z'])],
      tracked: list(['ls-files', '-z']) };
  } catch { return null; }
}
// A runner names files from its own root (a sub-folder of the repository): the same file when one name ends the other.
const lowerPath = p => String(p).replace(/\\/g, '/').toLowerCase();
function sameFile(a, b) { a = lowerPath(a); b = lowerPath(b); return a === b || a.endsWith('/' + b) || b.endsWith('/' + a); }
// Touched: the test file changed, or the file it is named after (a.test.ts → a.ts, a.tsx): code made slower
// by this task would otherwise pass under the longer timeout.
// 2026-11-18: a test in a `__tests__`, `tests` or `test` folder is named after its source file in the folder above
// (src/api/__tests__/exams.test.ts → src/api/exams.ts): those folder parts are dropped before the names are compared.
const withoutTestFolders = p => lowerPath(p).replace(/(^|\/)(?:__tests__|tests?)(?=\/)\/?/g, '$1');
function touched(file, changed) {
  const own = file.replace(/\.(?:test|spec)\.[^./]+$/i, '');
  const plain = withoutTestFolders(own);
  // 2026-11-18: and a changed source file with the same base name, whatever its folder (tests/unit/api/exams.test.ts ↔ src/api/exams.ts).
  const base = p => lowerPath(p).replace(/\.[^./]+$/, '').split('/').pop();
  return changed.some(c => sameFile(c, file) || (own !== file && (sameFile(c.replace(/\.[^./]+$/, ''), own) || sameFile(withoutTestFolders(c.replace(/\.[^./]+$/, '')), plain)
    || (!/\.(?:test|spec)\.[^./]+$/i.test(c) && base(c) === base(own)))));
}

const executableWord = w => String(w || '').split(/[\\/]/).pop().replace(/\.(?:exe|cmd|bat)$/i, '').toLowerCase();
// How a check's last command takes more words: a direct Vitest/Jest run as they are, an npm script after `--`.
// null for any other command, or when the command names another runner than the one whose output was read.
function runnerTail(words, runner) {
  const direct = found => (found === runner ? { dashDash: false } : null);
  const npm = rest => (/^(?:test|t|tst)$/.test(rest[0] || '') || (/^(?:run|run-script)$/.test(rest[0] || '') && /^[^-]/.test(rest[1] || ''))
    ? { dashDash: !rest.includes('--') } : null);
  const program = executableWord(words[0]);
  if (program === 'node') {
    const script = String(words[1] || '').replace(/\\/g, '/');
    if (/(?:^|\/)node_modules\/vitest\/vitest\.mjs$/i.test(script)) return direct('vitest');
    if (/(?:^|\/)node_modules\/(?:jest|jest-cli)\/bin\/jest(?:\.js)?$/i.test(script)) return direct('jest');
    if (/(?:^|\/)node_modules\/npm\/bin\/npm-cli\.js$/i.test(script)) return npm(words.slice(2));
    if (/(?:^|\/)node_modules\/npm\/bin\/npx-cli\.js$/i.test(script)) return direct(executableWord(words.slice(2).find(w => !w.startsWith('-'))));
    return null;
  }
  if (program === 'vitest' || program === 'jest') return direct(program);
  if (program === 'npx') return direct(executableWord(words.slice(1).find(w => !w.startsWith('-'))));
  if (program === 'npm') return npm(words.slice(1));
  return null;
}
// The last command of an ssh spec's remote line (`cd /d X && node …vitest.mjs run`): its words, and where added
// words go (before a trailing `2>&1`). null after a pipe, or with a redirection, a group or a variable in it:
// added words might reach another program there.
function lastCommand(line) {
  let start = 0, quoted = false, piped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') { quoted = !quoted; continue; }
    if (quoted || !(ch === ';' || ch === '\n' || ch === '|' || (ch === '&' && line[i - 1] !== '>' && line[i - 1] !== '<'))) continue;
    const pair = (ch === '&' || ch === '|') && line[i + 1] === ch;
    piped = ch === '|' && !pair;
    start = i + (pair ? 2 : 1);
    if (pair) i++;
  }
  if (quoted || piped) return null;
  const end = start + /(?:\s+\d?>&\d)*\s*$/.exec(line.slice(start)).index;
  const command = line.slice(start, end);
  if (/[<>()`$%^!]/.test(command)) return null;
  const found = [...command.matchAll(/"[^"]*"|\S+/g)];
  return { words: found.map(m => m[0].replace(/"/g, '')), spans: found.map(m => [start + m.index, start + m.index + m[0].length]), start, end };
}
// The remote command of an ssh spec ({ words, start }, see lastCommand) and the line it is in; null when it is none.
export function remoteCommand(executable, args) {
  if (executableWord(executable) !== 'ssh' || !Array.isArray(args) || !args.length) return null;
  const line = String(args[args.length - 1] || '');
  const last = lastCommand(line);
  return last && last.words.length ? { words: last.words, before: line.slice(0, last.start) } : null;
}
// 2026-12-02 (test 7, problem 9): the words of a Vitest or Jest command that name test files or folders (their places in
// `words`). The word after an option is that option's value, but for an option that takes none. [] = none, or not sure.
const NO_VALUE = /^--(?:no-.+|run|silent|coverage|ci|runInBand|verbose|color|globals|dom|isolate)$/;
export function testFilters(words, runner) {
  const program = executableWord(words[0]);
  const npmCli = program === 'node' && /(?:^|\/)npm-cli\.js$/i.test(String(words[1] || '').replace(/\\/g, '/'));
  let from;
  if (program === 'npm' || npmCli) { from = words.indexOf('--') + 1; if (!from) return []; }
  else if (program === 'node' && /(?:^|\/)npx-cli\.js$/i.test(String(words[1] || '').replace(/\\/g, '/'))) from = words.findIndex((w, i) => i > 1 && !w.startsWith('-')) + 1;
  else if (program === 'node') from = 2;
  else if (program === 'npx') from = words.findIndex((w, i) => i > 0 && !w.startsWith('-')) + 1;
  else from = 1;
  if (runner === 'vitest' && /^(?:run|watch|dev)$/.test(words[from] || '')) from++;
  const out = [];
  for (let i = from; i < words.length; i++) {
    const before = words[i - 1] || '';
    if (words[i].startsWith('-') || (i > from && before.startsWith('-') && !before.includes('=') && !NO_VALUE.test(before))) continue;
    out.push(i);
  }
  return out;
}
// A file name added to a remote shell line: quoted when it holds more than plain path signs.
function shellWord(file) {
  if (/["%$`!^&|<>\r\n\\]/.test(file)) return null;
  return /^[\w./@+-]+$/.test(file) ? file : '"' + file + '"';
}
// The spec's args with the failing files in place of the files and folders it named, and the longer timeout; for ssh, at
// the end of its remote line. 2026-12-02: the files were added to the folders, so all of them ran again and the rerun
// never showed "this one file passed" (test 7: a known slow test was never excused).
export function rerunArgs(executable, args, files, runner, timeout = RERUN_TIMEOUT) {
  const limit = timeout ? [timeout] : [];
  if (typeof executable !== 'string' || !Array.isArray(args) || args.some(a => typeof a !== 'string') || !files.length) return null;
  // Jest reads each file as a pattern: a pattern sign in a name could match no file, and an empty run proves nothing.
  if (runner === 'jest' && files.some(f => /[[\](){}+*?^$|]/.test(f))) return null;
  if (executableWord(executable) === 'ssh') {
    const line = args[args.length - 1] || '';
    const last = lastCommand(line);
    const tail = last && !last.words.some(w => RERUN_UNSAFE.test(w)) ? runnerTail(last.words, runner) : null;
    const words = files.map(shellWord);
    if (!tail || words.includes(null)) return null;
    const added = [...(tail.dashDash ? ['--'] : []), ...words, ...limit].join(' ');
    const drop = testFilters(last.words, runner).map(i => last.spans[i]);
    const kept = drop.reduceRight((text, [a, b]) => text.slice(0, a).replace(/\s+$/, '') + text.slice(b), line.slice(0, last.end));
    return [...args.slice(0, -1), kept.replace(/\s+$/, '') + ' ' + added + line.slice(last.end)];
  }
  if (args.some(a => RERUN_UNSAFE.test(a))) return null;
  const tail = runnerTail([executable, ...args], runner);
  const drop = new Set(testFilters([executable, ...args], runner).map(i => i - 1));
  return tail ? [...args.filter((_, i) => !drop.has(i)), ...(tail.dashDash ? ['--'] : []), ...files, ...limit] : null;
}

// The rerun offer for a finished check: { file, spec, lines } (the CLI writes the spec and prints the lines), or
// null. `specArg` is the spec path as given on the command line and `script` this helper's path: the stop hook
// matches CHECK RETIRED's `failed` against the command as typed (quotes dropped), so it is built the same way.
export async function rerunSuggestion({ receipt, spec, specArg, script, timeout = RERUN_TIMEOUT }) {
  try {
    if (!receipt || receipt.status !== 'failed' || receipt.reason || receipt.signal || !Number.isInteger(receipt.nativeExitCode) || receipt.nativeExitCode === 0) return null;
    // 2026-12-22 (review of 1.6.5): exit 255 of a run on the second PC is ssh's own "the connection was lost": no answer of the
    // tests, so nothing in it is retired.
    if (receipt.remote && receipt.nativeExitCode === 255) return null;
    if (!receipt.source || typeof receipt.source.toplevel !== 'string' || !spec || typeof specArg !== 'string' || typeof script !== 'string' || /["\r\n]/.test(specArg + script)) return null;
    const cut = Math.max(specArg.lastIndexOf('/'), specArg.lastIndexOf('\\'));
    const name = specArg.slice(cut + 1).replace(/\.json$/i, '');
    if (!name || name.toLowerCase().endsWith(RERUN_SUFFIX)) return null;   // timed out again at 60 s: no load noise
    const { timeoutFailures } = await import('./run-summary.mjs');
    const read = file => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
    const failures = timeoutFailures(read(receipt.stdout) + '\n' + read(receipt.stderr));
    if (!failures) return null;
    // Each failing file must be a file of this repository (its name was read right) that this task does not touch.
    const git = taskFiles(receipt.source.toplevel, typeof spec.base === 'string' && /^[\w./-]+$/.test(spec.base) && !spec.base.startsWith('-') ? spec.base : '');
    if (!git || failures.files.some(f => !git.tracked.some(t => sameFile(t, f)) || touched(f, git.changed))) return null;
    const args = rerunArgs(spec.executable, spec.args || [], failures.files, failures.runner, timeout);
    if (!args) return null;
    const quote = p => (/\s/.test(p) ? `"${p}"` : p);
    const command = file => `node ${quote(script)} --spec ${quote(file)}`;
    const shown = failures.files.join(', ');
    const lines = [`CHECK_RERUN: only timeouts, in test files this change does not touch: ${shown}`,
      'CHECK RETIRED: ' + JSON.stringify({ failed: command(specArg), replacement: command(specArg.slice(0, cut + 1) + name + RERUN_SUFFIX + '.json'),
        reason: `every failure is a test timeout, in test files this change does not touch (${shown}); the replacement reruns only them with ${RERUN_TIMEOUT}` })];
    if (lines.some(l => redact(l) !== l)) return null;   // a masked word would make a wrong command
    // The CLI refuses a spec over 64 KB (see below): such a rerun spec would only fail.
    if (Buffer.byteLength(JSON.stringify({ ...spec, args }, null, 2) + '\n') > 64000) return null;
    return { file: path.join(path.dirname(path.resolve(specArg)), name + RERUN_SUFFIX + '.json'), spec: { ...spec, args }, lines, files: [...failures.files], runner: failures.runner };
  } catch { return null; }
}

// The rerun's own totals say every one of its `files` ran and every test in them passed: Vitest `Test Files  N passed (N)`
// and `Tests  M passed (M)`, Jest `Test Suites: N passed, N total` and `Tests: M passed, M total`. Anything else (a
// skipped or todo test, another count, another runner) is false.
const ANSI_CODES = /\x1b\[[0-9;]*[A-Za-z]/g;
export function everyTestPassed(text, runner, files) {
  const lines = String(text || '').replace(ANSI_CODES, '').split(/\r?\n/).map((l) => l.trim());
  const one = (re) => { const hits = lines.map((l) => re.exec(l)).filter(Boolean); return hits.length ? hits[hits.length - 1] : null; };
  const both = (m) => Boolean(m) && m[1] === m[2] && Number(m[1]) > 0;
  if (runner === 'vitest') {
    const f = one(/^Test Files\s+(\d+) passed \((\d+)\)$/), t = one(/^Tests\s+(\d+) passed \((\d+)\)$/);
    return both(f) && Number(f[1]) === files && both(t);
  }
  if (runner === 'jest') {
    const f = one(/^Test Suites:\s+(\d+) passed, (\d+) total$/), t = one(/^Tests:\s+(\d+) passed, (\d+) total$/);
    return both(f) && Number(f[1]) === files && both(t);
  }
  return false;
}

// 2026-11-30 (owner, light path C, task 2: "a known timeout is not the builder's problem"). Test 6: one timeout in a test
// file the task never touched cost two CHECK RETIRED lines, two reruns and 5 idle minutes. When the rerun offer above
// exists (every failure a test timeout, in test files this change does not touch), the tool now runs that rerun itself,
// at once. Both runs on the same code, the rerun passed: the check counts as passed, and its receipt says so — `retired`
// names the files, the first exit code and the rerun's receipt; `nativeExitCode` is the check's result after the rerun,
// 0. The rerun failed too, or any doubt: the first receipt stays failed, as before, and the rerun's own summary shows.
// Only timeouts: a failure of another kind in an untouched test can be this change's bug (shared state), and stays the
// builder's. `run`: tests only (in place of runCommand). Returns { receipt, lines } or null (no rerun to make).
// Review (2026-11-30, both reviewers): the rerun keeps the suite's own timeout (no 60 s limit: a slowdown this change
// caused times out again), and its output must show every rerun file and every test in them passed (a test that
// skipped itself, or a file that did not run, is no pass).
export async function retireTimeouts({ receipt, spec, specArg, script, run = runCommand, note }) {
  const offer = await rerunSuggestion({ receipt, spec, specArg, script, timeout: '' });
  if (!offer) return null;
  const files = offer.files.join(', ');
  // The file names the command for the reader; the run below keeps its own words, a saved address in them included.
  fs.writeFileSync(offer.file, JSON.stringify((await import('./saved-address.mjs')).specForFile(offer.spec), null, 2) + '\n');
  let again = null;
  try { again = await run({ ...offer.spec, note }); } catch (e) { again = { status: 'failed', reason: String(e && e.message || e) }; }
  const first = receipt.source || {}, next = (again && again.source) || {};
  const sameCode = Boolean(first.treeAfter) && first.treeBefore === first.treeAfter && next.treeBefore === first.treeAfter && next.treeAfter === first.treeAfter;
  const readLog = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
  const ran = again ? readLog(again.stdout) + '\n' + readLog(again.stderr) : '';
  const allPassed = Boolean(again) && everyTestPassed(ran, offer.runner, offer.files.length);
  if (!again || again.status !== 'passed' || again.nativeExitCode !== 0 || again.reason || again.signal || !sameCode || !allPassed) {
    const { summaryLines } = await import('./run-summary.mjs');
    const why = again && again.status === 'passed' && again.nativeExitCode === 0
      ? (!sameCode ? 'the code changed between the two runs' : 'the rerun does not show every test of those files passed (one skipped, or a file did not run)')
      : 'the rerun alone failed too';
    return { receipt, lines: [`NOT RETIRED: ${files} — ${why}; the check stays failed`, ...summaryLines(again || {}).map((l) => redact(l))] };
  }
  const retired = { ...receipt, status: 'passed', nativeExitCode: 0,
    retired: { files: [...offer.files], firstExitCode: receipt.nativeExitCode, rerunRunId: again.runId, rerunStdout: again.stdout || '', at: new Date().toISOString() } };
  delete retired.runDir;
  if (receipt.runDir) saving(receipt.runDir, () => fs.writeFileSync(path.join(receipt.runDir, 'metadata.json'), JSON.stringify(retired, null, 2)));
  return { receipt: { ...retired, ...(receipt.runDir ? { runDir: receipt.runDir } : {}) },
    lines: [`RETIRED: ${files} — timed out in the full run and passed when run again alone (rerun receipt ${again.runId}); the check counts as passed, and the final report names it`] };
}

// 2026-12-08 (owner, last fix part 2, C7; test 11 problem 13): a focused run typed as `… 2>&1 | tail -4 | cut -c1-300`
// cut the CHECK_COMPLETED line, and the gate read the receipt only from that printed line, so the run was not counted
// and this was found only at the end. The gate now counts a run whose receipt line shows at least its start
// (`CHECK_COMPLETED {"runId":"<id>"`: a tail keeps it, a cut keeps its start) by reading the run's own record
// (hooks/lib/transcript-scan.js cutReceipt). A pipe that drops the receipt line (a head) is the case left: this tool
// cannot tell such a pipe from one that keeps every line (a round's step runner reads it through a pipe too), so it
// refuses nothing and says, first, on stderr, in a line short enough to outlive a head or a cut, how a run is counted and
// the exact command to run alone. A step runner that checks the receipt itself sets SANAD_RUN_STEP=1 and gets no such
// line. The receipt is the same either way: this changes no proof.
export function outputIsPiped(fd = 1) {
  try { const s = fs.fstatSync(fd); return !s.isFile() && !s.isCharacterDevice() && !(fd === 1 && process.stdout.isTTY); } catch { return false; }
}
// One shell word for Git Bash, as steps.mjs q (2026-12-09, owner: "every path in a printed command is quoted").
const pathWord = (p) => { const v = String(p).replace(/\\/g, '/'); return /^[A-Za-z0-9_\/.:=,@%+~-]+$/.test(v) ? v : `'${v.replace(/'/g, `'\\''`)}'`; };
// 2026-12-17 (owner, item A after 1.6.0): a pipe that only shows or filters the output (grep, tail, head, cut, ...) is now
// counted from the run's own record even when its receipt line is gone (transcript-scan.js cutReceipt); a pipe into any
// other program is not. The line says so, and still ends with the command to run alone.
export const pipedLine = (script, specArg) => `PIPED: counted from this run's own record when the pipe only shows or filters the output (grep, tail, head, cut); a pipe into another program is not counted. Or run it alone: node ${pathWord(script)} --spec ${pathWord(specArg)}`;

// 2026-12-16 (Codex review PR 113, family 13): the command line runs in a function, not as a top-level await, so this
// module has finished loading when the suite's record is looked up through sanad.mjs (ranSuite), which imports this module:
// a top-level await here would never settle.
if (isMain(import.meta.url)) void (async () => {
  const piped = outputIsPiped(1) && process.env.SANAD_RUN_STEP !== '1' && process.argv.length === 4
    ? pipedLine(path.resolve(process.argv[1]), process.argv[3]) : '';
  if (piped) process.stderr.write(piped + '\n');
  let record = null, ended = { ok: false, exit: null };   // the full suite's wait record (item 31), and its end
  try {
    if (process.argv.length !== 4 || process.argv[2] !== '--spec') throw new Error('Use --spec ABSOLUTE_JSON_FILE.');
    const spec = path.resolve(process.argv[3]);
    if (fs.statSync(spec).size > 64000) throw new Error('Verification specification exceeds 64 KB.');
    const input = JSON.parse(fs.readFileSync(spec, 'utf8'));
    const say = line => process.stdout.write(line + '\n');
    // 2026-12-15 (owner, 1.5.0 item 31): "The task report shows how long the session waited on it." The task's full suite
    // keeps a record in Sanad's state folder (wait-job.mjs waitFileOf): when it started, when it held this PC, when it ended
    // and whether it passed; wait-job.mjs adds each time the session waited on it in the foreground (suiteWaitedMs).
    // 2026-12-16 (Codex review PR 113, family 13): the suite is found from the task (wait-job.mjs suiteRecordFile: the run's
    // command and folder are the task's suite command), whatever the spec file is called, once this PC is held; the record
    // is written by suiteRecorder only once the check accepted the run, each write for its own run id. Round 3: figures
    // only; whether the run is the suite (onAccepted's answer) never depends on a write.
    record = suiteRecorder({ spec });
    const hooks = {
      onHeld: async (run) => { record.onHeld(); record.use(await suiteRecordFile(run)); },
      onAccepted: (run) => { record.onAccepted(run); return Boolean(record.file); },
    };
    // 2026-12-15 (owner, 1.5.0 item 46): every run goes through runFresh: a suite run whose code changed under it is stale
    // (its receipt is never printed) and runs again on the new code in this same job.
    const fresh = (spec) => runFresh(runCommand, { ...spec, ...hooks }, { say });
    // 2026-12-16 (owner, family 54): the tool chooses where this run goes (placeSpec); the receipt keeps the one line.
    // Said only where there was a choice (a spec for the second PC); a run with no choice keeps its line in the receipt.
    // 2026-12-22 (owner, 1.6.5): the owner's own session with no task: its plain spec goes to the second PC too (second-pc-run.mjs).
    const secondPcRun = await remoteTool('second-pc-run.mjs').catch((e) => { sayFault(e); return null; });
    const chosen = secondPcRun ? await secondPcRun.placeFirst(input, { say, place: placeSpec }) : await placeSpec(input, { say });
    if (chosen.placed && executableWord(input.executable) === 'ssh') say(`PLACED: ${chosen.placed}`);
    let ranSpec = chosen.spec;
    // Round 4 (r4 f4): neither PC had room until the limit: no run and no receipt (placeRun said the STOPPED line). Exit 2.
    let result = chosen.stop ? null : await fresh({ ...ranSpec, note: say, placed: chosen.placed, ...(chosen.fellBack ? { fellBack: true } : {}) });
    if (!result) {
      ended = { ok: null, exit: null, stopped: 'no free PC' };
      process.exitCode = 2;
    } else
    // 2026-12-15 (owner, 1.5.0 item 37): a service this task started on the second PC could not start, so the run was not
    // started. Its one line, and no receipt (no CHECK_COMPLETED, nothing in the output folder): no failed-run record. Exit 2.
    if (result && result.servicesStop) {
      say(result.servicesStop);
      ended = { ok: null, exit: null, stopped: 'remote services' };
      process.exitCode = 2;
    } else {
    // 2026-12-06 (owner: "if the other PC does not answer, the work runs here as today, with one line that says so"): a
    // spec for the test machine carries the same command for this PC (`here`, specs.mjs). When the machine gave no answer
    // before the command started, that command runs here, bound to this folder's code as every local run is.
    if (result.status === 'failed' && hereFallback(ranSpec, result) && await sameHere(ranSpec, result.remote)) {
      say(`HERE: the test machine (${result.remote.host}) did not answer before the check, so this check runs on this PC`);
      ranSpec = { ...ranSpec, ...ranSpec.here };
      delete ranSpec.here;
      // 2026-12-15 (owner, 1.5.0 item 31): this run fell back to this PC, so it is held to this PC's limit (holdHere).
      result = await fresh({ ...ranSpec, note: say, fellBack: true, placed: `this PC — ${result.remote.host} could not show this task's code before the check` });
    }
    // 2026-12-22 (owner, 1.6.5): "If the tests need a database, a service or an env file that is missing there, run that part
    // on this PC and say in one line what is missing." Only a thing that is certainly missing there (missingThere).
    // 2026-12-22 (review of 1.6.5): missingThere also makes sure that `here` is the same check, and the run here counts only
    // for the very code that failed there: with other code here by then, the failure there stays the result.
    const missing = result.status === 'failed' && secondPcRun ? await secondPcRun.missingThere(ranSpec, result, { say }) : '';
    if (missing) {
      say(`HERE: this check failed on the second PC and runs again on this PC — ${missing}`);
      const hereSpec = { ...ranSpec, ...ranSpec.here };
      delete hereSpec.here;
      const again = await fresh({ ...hereSpec, note: say, fellBack: true, placed: `this PC — ${missing}` });
      if (again.status === 'passed' && again.source?.treeBefore !== result.source?.treeBefore) say('SECOND PC: the code here changed after the run there, so the run here is for other code; the failure there stays the result. Run the check again');
      else { ranSpec = hereSpec; result = again; }
    }
    // 2026-12-15 (owner, 1.5.0 item 46): the code kept changing under every run (stale-run.mjs MAX_RESTARTS): its STALE RUN
    // line ("…; no result is counted") is out, and no receipt follows: no pass and no failed run. Exit 3.
    if (result.status === STALE_KIND) {
      ended = { ok: null, exit: null, stopped: 'stale' };
      process.exitCode = 3;
    } else {
    // A failed check names its totals and failing tests here, read from its saved logs (run-summary.mjs,
    // 2026-11-13); the receipt line stays last.
    const { summaryLines } = await import('./run-summary.mjs');
    // Only test timeouts, in test files this task does not touch: the tool reruns them alone at once (retireTimeouts,
    // 2026-11-30); a passing rerun retires them. Any error leaves the first receipt and its exit as they were.
    let retire = null;
    // 1.6.2 (Codex review round 2 of PR 2): a record that cannot be saved is said at once (the catch below), never swallowed.
    try { retire = await retireTimeouts({ receipt: result, spec: ranSpec, specArg: process.argv[3], script: path.resolve(process.argv[1]).replace(/\\/g, '/'), note: say }); } catch (e) { if (e && e.receiptNotSaved) throw e; retire = null; }
    if (retire && retire.receipt.status === 'passed') result = retire.receipt;
    // 2026-12-16 (Codex review PR 113, family 3, round 2): no failure counts as old; a failed suite of the task (a wait
    // record is named for it) gets the one OLD FAILURES NOT CHECKED line (old-failures.mjs), and stays failed.
    // 2026-12-22 (1.6.5 addition U): the suite has ended, so its pair is over: the runs that compare its failures take their
    // turn on the machine as every other run, never beside the proof and outside its part of the cores.
    leavePair();
    let old = null;
    // 2026-12-20 (Codex attack on PR 118): a suite that ran on the second PC keeps no wait record, so its known failures were
    // never read; its command for this PC (`here`) says whether it is the task's suite.
    // 2026-12-21 (owner, 1.6.5 item 3): "when the suite ran on the test machine, the tool runs each untouched failing test
    // file alone there". A spec for the second PC with no `here` (written by hand) was never asked at all; its command is
    // read from its own line (old-failures.mjs suiteCommandHere) and tested as the task's suite the same way.
    const remoteSuite = result.status !== 'passed' && executableWord(ranSpec.executable) === 'ssh';
    const hereCommand = remoteSuite ? (hereOk(ranSpec) ? { cwd: ranSpec.cwd, ...ranSpec.here } : await (await import('./old-failures.mjs')).suiteCommandHere(ranSpec)) : null;
    const suiteFile = record.file || (hereCommand ? await suiteRecordFile(hereCommand) : '');
    if (suiteFile && result.status !== 'passed') {
      try { old = await (await import('./old-failures.mjs')).checkOldFailures({ receipt: result, spec: ranSpec, notesDir: path.dirname(suiteFile) }); } catch { old = null; }
    } else if (hereCommand && await sessionSuite(hereCommand)) {
      // 2026-12-22 (review of 1.6.5): the suite of a session with no task, compared with the integration branch; its files stay
      // in the run's own new folder: the folder all runs share can hold another task's task.json (third review of 1.6.5).
      try { old = await (await import('./old-failures.mjs')).checkOldFailures({ receipt: result, spec: ranSpec, notesDir: result.runDir, sessionBase: (await import('./proof-record.mjs')).defaultBase(result.source.toplevel) }); } catch { old = null; }
    }
    if (!(retire && retire.receipt.status === 'passed')) for (const line of summaryLines(result)) say(redact(line));
    for (const line of retire ? retire.lines : []) say(line);
    for (const line of old ? old.lines : []) say(redact(line));
    // 2026-12-15 (owner, 1.5.0 item 45): a saved project fact whose command could not run here (not found, not runnable)
    // is marked stale, so the next task start learns it again (project-facts.mjs noteUse). The receipt is not changed.
    try { const stale = (await import('./project-facts.mjs')).noteUse({ cwd: ranSpec.cwd, executable: ranSpec.executable, args: ranSpec.args, receipt: result }); if (stale) say(stale); } catch { /* a fact never fails the check */ }
    // 2026-12-15 (owner, 1.5.0 item 31): the suite's end (written in `finally`; a failed suite still blocks, as before).
    ended = { ok: result.status === 'passed', exit: result.status === 'passed' ? 0 : result.nativeExitCode ?? null };
    process.stdout.write('CHECK_COMPLETED ' + JSON.stringify(result) + '\n');
    process.exitCode = result.status === 'passed' ? 0 : result.nativeExitCode || 1;
    }   // 2026-12-15 (owner, 1.5.0 item 46): the end of a run that ended on its own code
    }   // 2026-12-15 (owner, 1.5.0 item 37): the end of the run that was started
  } catch (error) {
    // Item A (2026-12-17): a record that could not be saved names the fix and the command to run again, in its one line.
    const fix = error && error.receiptNotSaved ? `. Fix: make that folder writable, or set the spec's outputRoot to a folder outside the repository that you can write, then run it again: node ${pathWord(path.resolve(process.argv[1]))} --spec ${pathWord(process.argv[3])}` : '';
    process.stderr.write('CHECK_FAILED ' + redact(error.message) + fix + '\n'); process.exitCode = 1;
  }
  finally { if (record) record.done(ended); }
})();
