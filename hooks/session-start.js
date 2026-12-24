#!/usr/bin/env node
/*
 * session-start.js — SessionStart hook.
 * Prints the git/PR state CLAUDE.md wants checked BEFORE any work, so it no
 * longer depends on Claude remembering a memory rule:
 *   - current branch + the integration branch (staging → develop → dev)
 *   - one line per owner rule switch that is on (git config sanad.*), none when none is on
 *   - one line per retired setting still set (sanad.stopRound, sanad.lateCheckLines, sanad.outsideList), once per plugin version
 *     (2026-12-15, owner, 1.5.0 item 32; it was once a session)
 *   - ahead/behind upstream and vs origin/<integration> (fresh `git fetch`)
 *   - uncommitted file count
 *   - the branch's PR (number, state, draft, base) — and a loud warning when
 *     that PR is already MERGED (start a new branch off fresh origin/<integ>)
 *   - a warning when sitting on a shared branch
 *   - after a compact or a resume, while this work tree has a Sanad task: its repo, notes folder and size, and the
 *     `sanad.mjs next` command to run now (2026-12-21, owner, 1.6.5 item 1; lib/task-resume.cjs)
 *
 * stdout becomes session context. Not a git repo → prints nothing of the git
 * state; git missing → one line that names its install; offline → prints local
 * state and labels remote data as stale. When the developer must see something
 * (setup changed the settings file, a newer Sanad is out), the output is JSON:
 * systemMessage for the screen, the same text as additionalContext.
 * Fail-OPEN, never blocks.
 *
 * Author: Eng. Mohammed Almutairi - Developzone.net
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

function readStdin() {
  try {
    let s = fs.readFileSync(0, 'utf8');
    if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
    return s;
  } catch (e) { return ''; }
}

let input = {};
try { input = JSON.parse(readStdin().trim() || '{}'); } catch (e) { input = {}; }
const cwd = input.cwd || process.cwd();

// 2026-12-11 (owner, PR 1 item 2): the owner typed "do not use Sanad in this project": this hook prints only that one
// line (no setup, no git state). The push guard stays on. Any error reads as on: the hook runs as before.
try {
  const off = require('./lib/sanad-off.cjs').isOff({ session_id: input.session_id, cwd });
  if (off.off === true && off.scope === 'project') {
    process.stdout.write("Sanad is off for this project; type 'use Sanad again in this project' to turn it on.\n");
    process.exit(0);
  }
} catch (e) { /* the hook runs as before */ }

// Review 2026-12-11 (Codex, note 9): the host stops this hook at 45 s (hooks.json), and a stopped hook says nothing, so
// the setup and update notices of that session would be lost for good (both are saved as said). Every step gets a limit
// cut to the time left of a 35 s budget; a step with too little time left is not run, and one line names it. A slow step
// (one with a label: the network, gh, the stack script) leaves RESERVE_MS for the quick local git reads after it.
// SANAD_SESSION_BUDGET_MS replaces the budget, for tests only.
const STARTED = Date.now();
const BUDGET_SEAM = process.env.SANAD_SESSION_BUDGET_MS;
const BUDGET_MS = BUDGET_SEAM && /^\d+$/.test(BUDGET_SEAM) ? Number(BUDGET_SEAM) : 35000;
const RESERVE_MS = Math.min(5000, Math.floor(BUDGET_MS / 4));
const MIN_STEP_MS = 250;
const skipped = [];   // the steps stopped or not run for time
/** The limit of a step: its own, cut to the time left. 0: too little time left, do not run it. */
function stepLimit(want, slow) {
  const left = STARTED + BUDGET_MS - Date.now() - (slow ? RESERVE_MS : 0);
  return left < MIN_STEP_MS ? 0 : Math.min(want, left);
}

// SANAD_SESSION_SKIP_STEPS, tests only: commands (`|`-separated starts of "<cmd> <args>") treated as out of time.
const SKIP_SEAM = String(process.env.SANAD_SESSION_SKIP_STEPS || '').split('|').map((s) => s.trim()).filter(Boolean);
function run(cmd, args, timeout, label) {
  const forced = SKIP_SEAM.some((s) => [cmd, ...args].join(' ').startsWith(s));
  const limit = forced ? 0 : stepLimit(timeout || 8000, !!label);
  if (!limit) { skipped.push(label || cmd + ' ' + args[0]); return ''; }
  try {
    return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: limit, windowsHide: true }).trim();
  } catch (e) {
    if (e && e.code === 'ETIMEDOUT') skipped.push(label || cmd + ' ' + args[0]);
    return '';
  }
}
// A quiet fetch prints nothing on success, so judge it by its exit status.
function succeeds(cmd, args, timeout, label) {
  return exitCode(cmd, args, timeout, label) === 0;
}
function exitCode(cmd, args, timeout, label) {
  const limit = stepLimit(timeout || 8000, !!label);
  if (!limit) { skipped.push(label || cmd + ' ' + args[0]); return -1; }
  try {
    execFileSync(cmd, args, { cwd, stdio: 'ignore', timeout: limit, windowsHide: true });
    return 0;
  } catch (e) {
    if (e && e.code === 'ETIMEDOUT') skipped.push(label || cmd + ' ' + args[0]);
    return typeof e.status === 'number' ? e.status : -1;
  }
}

// The conflict check, the same on old and new git (2026-12-11, owner): `git merge-tree --write-tree` (git 2.38+) exits
// 0 when the merge is clean and 1 when it conflicts, the merged tree on its first output line. No --quiet: only recent
// git takes it (2.39, 2.40, 2.43, 2.45, 2.47 and 2.49 refuse it; 2.53 takes it), and the check then said nothing. The merged
// objects go to a temp object folder, removed after, so nothing is written in the repository.
// 0 clean · 1 conflict · -1 not known (old git, an error, no time).
function conflictCheck(base) {
  const label = 'conflict check';
  const objects = run('git', ['rev-parse', '--path-format=absolute', '--git-path', 'objects']);
  if (!objects) return -1;
  const limit = stepLimit(15000, true);
  if (!limit) { skipped.push(label); return -1; }
  let tmp = '';
  try {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-merge-'));
    const env = { ...process.env, GIT_OBJECT_DIRECTORY: tmp, GIT_ALTERNATE_OBJECT_DIRECTORIES: objects };
    const r = spawnSync('git', ['merge-tree', '--write-tree', base, 'HEAD'], { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: limit, windowsHide: true });
    if (r.error) { if (r.error.code === 'ETIMEDOUT') skipped.push(label); return -1; }
    const tree = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(String(r.stdout || '').split(/\r?\n/)[0]);
    return tree && (r.status === 0 || r.status === 1) ? r.status : -1;
  } catch { return -1; } finally {
    if (tmp) { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* left in the temp folder */ } }
  }
}

// These lines show the settings Git reads at startup. They do not prove who set them.
const YES = (v) => /^(?:true|yes|on|1)$/i.test(v);
const TRUE = (v) => v.trim().toLowerCase() === 'true';
// The task tool reads these values from the first line of Git's output.
const taskValue = (v) => v.split(/\r?\n/, 1)[0].trimStart();
// 2026-12-12 (owner, PR 2 item 8): sanad.stopRound is retired (review rounds go on until every note is closed); it is
// no switch any more, and RETIRED_KEYS below names it once per session when it is still set.
const OWNER_SWITCHES = [
  { key: 'sanad.lane', on: (v) => v.trim().toLowerCase() === 'workflow', means: () => 'a push from this clone skips the independent reviewer' },
  { key: 'sanad.ticketRequired', on: (v) => v.trim() === 'false', means: () => 'a commit subject needs no ticket ID' },
  { key: 'sanad.testsOnlyLane', on: (v) => YES(taskValue(v)), means: () => 'a change that touches only tests takes the light path' },
  { key: 'sanad.designChoice', on: (v) => YES(taskValue(v)), means: () => 'the owner chooses between the two designs before a big design is built' },
  { key: 'sanad.carryDecision', on: TRUE, means: () => 'an answer the owner gave in this task can close a later note about the same thing' },
  // 2026-12-11 (owner, PR 1 item 7): `allow` lets AI attribution lines through the commit and push guards; any other
  // value keeps today's rule (they are refused).
  { key: 'sanad.attribution', on: (v) => taskValue(v).trim().toLowerCase() === 'allow', means: () => 'AI attribution lines are allowed in commits and PRs' },
];
const SCOPE_NAME = { local: 'this repository', worktree: 'this repository', global: 'global', system: 'system', command: 'command line' };
const SWITCH_KEYS = '^sanad\\.(' + OWNER_SWITCHES.map((sw) => sw.key.split('.')[1].toLowerCase()).join('|') + ')$';
function shown(v, limit) {
  const s = v.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
  return s.length > limit ? s.slice(0, limit) + '…' : s;
}
function switchRecords(pattern, ...options) {
  // Git separates scope, origin and each key/value pair with NUL.
  const parts = run('git', ['config', '-z', '--show-scope', '--show-origin', ...options, '--get-regexp', pattern]).split('\0');
  const records = [];
  for (let i = 0; i + 3 < parts.length; i += 3) {
    const [scope, origin, entry] = parts.slice(i, i + 3);
    const nl = entry.indexOf('\n');
    const key = (nl < 0 ? entry : entry.slice(0, nl)).toLowerCase();
    records.push({ key, scope, origin, value: nl < 0 ? '' : entry.slice(nl + 1) });
  }
  return records;
}

function ownerSwitchLines() {
  const used = new Map();
  for (const record of switchRecords(SWITCH_KEYS)) used.set(record.key, record);
  const lines = [];
  for (const sw of OWNER_SWITCHES) {
    const hit = used.get(sw.key.toLowerCase());
    if (!hit) continue;
    const scope = SCOPE_NAME[hit.scope] || 'unknown scope';
    const setting = sw.key + ' = ' + shown(hit.value, 40) + ' (' + scope + ')';
    const origin = ' [origin: ' + shown(hit.origin, 160) + ']';
    if (sw.on(hit.value)) lines.push('Owner switch on: ' + setting + ' — ' + sw.means(hit.value) + origin);
  }
  return lines;
}

// 2026-12-12 (owner, PR 2 item 8: "An old setting that was deleted gets one clear line naming its replacement, shown once,
// and it never blocks the work."): the old slow path's switches are gone. A retired key still set in any scope (this
// repository, global, system, the command line) gets one plain line, on screen and in the context, once per session: the
// session ids already told are kept in <state>/sanad-retired-said.json (the Sanad state folder, never a session folder),
// so a resume or a compact of the same session says nothing again. With no session id, or a record that cannot be read
// or written, the line is said (saying it twice is better than never). It never blocks and changes no setting.
// 2026-12-15 (owner, 1.5.0 item 32): once per plugin version now, not once per session (pluginVersion below).
const RETIRED_KEYS = [
  { key: 'sanad.stopRound', instead: 'review rounds now go on until every note is closed' },
  { key: 'sanad.lateCheckLines', instead: 'the second look no longer waits for check lines' },
  { key: 'sanad.outsideList', instead: 'items outside the ticket go to the one backlog file' },
];
const RETIRED_PATTERN = '^sanad\\.(' + RETIRED_KEYS.map((k) => k.key.split('.')[1].toLowerCase()).join('|') + ')$';
const SAID_FILE = 'sanad-retired-said.json', SAID_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
// 2026-12-12 (review of PR 2, F13): a relative SANAD_STATE_DIR was written where the hook ran, inside the project. The
// state folder is made absolute (from the folder this process runs in, where a write would land), and the record is not
// written when that folder is inside the session's repository: Sanad never adds its own files to a project. The line is
// still said (no record: the next start of this session says it again).
const stateDir = () => path.resolve(process.env.SANAD_STATE_DIR || path.join(os.homedir(), '.claude', 'state'));
// The real path of a folder that may not exist yet: its nearest existing parent's real path, with the rest added.
function realFolder(dir) {
  let head = dir, rest = '';
  for (;;) {
    try { return path.join(fs.realpathSync.native(head), rest); } catch (e) { /* go up one folder */ }
    const up = path.dirname(head);
    if (up === head) return dir;
    rest = path.join(path.basename(head), rest);
    head = up;
  }
}
// 2026-12-12 (Codex review PR 110 F21): an empty answer of `git rev-parse --show-toplevel` (out of time, skipped, an
// error) read as "no repository", so the record was written inside the repository. Only git's own "not a git repository"
// answer counts as outside; any other failure is unknown, and unknown saves nothing (the line is still said).
// true: inside · false: outside · null: not known.
function insideRepository(dir) {
  const args = ['rev-parse', '--show-toplevel'];
  const forced = SKIP_SEAM.some((s) => ['git', ...args].join(' ').startsWith(s));
  const limit = forced ? 0 : stepLimit(8000, false);
  if (!limit) { skipped.push('git rev-parse'); return null; }
  const r = spawnSync('git', args, { cwd, env: { ...process.env, LC_ALL: 'C', LANGUAGE: 'C' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: limit, windowsHide: true });
  if (r.error) { if (r.error.code === 'ETIMEDOUT') skipped.push('git rev-parse'); return null; }
  const top = String(r.stdout || '').trim();
  if (r.status !== 0 || !top) return r.status === 128 && /not a git repository/i.test(String(r.stderr || '')) ? false : null;
  const rel = path.relative(realFolder(path.resolve(top)), realFolder(dir));
  return rel === '' || (rel.split(/[\\/]/)[0] !== '..' && !path.isAbsolute(rel));
}
// 2026-12-12 (Codex review PR 110 F22): two sessions that started together read the same record and the later write
// erased the earlier one's entry. One session at a time updates it: it takes <record>.lock (created only when absent;
// one older than SAID_LOCK_STALE_MS is left by an ended start and is removed), reads the record again, merges its entry,
// writes the whole record under a temporary name and renames it into place, then frees the lock. A lock not taken in
// time saves nothing (the next start of this session says the line again).
const SAID_LOCK_STALE_MS = 10000;
const pause = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (e) { /* no wait */ } };
function readSaid(file) {
  let said = {};
  try { said = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { said = {}; }
  return said && typeof said === 'object' && !Array.isArray(said) ? said : {};
}
// 2026-12-15 (owner, 1.5.0 item 32): "The notice about retired settings lines (sanad.stopRound, sanad.lateCheckLines)
// prints at the start of every session. Print it once per plugin version." The record's key is now the plugin version
// ('version:<v>', from .claude-plugin/plugin.json), not the session id: the first start of a version says each retired key
// still set, every later start of that version (any session) says nothing, and a new version says it again once. Only one
// version entry is kept (an older version's is dropped when the new one is saved), and a version entry never expires by
// age. Older session-id entries still expire after SAID_KEEP_MS. No version read: no record, the line is said (twice is
// better than never). SANAD_PLUGIN_VERSION replaces the version read, for tests only.
const VERSION_KEY = 'version:';
function pluginVersion() {
  const seam = String(process.env.SANAD_PLUGIN_VERSION || '').trim();
  if (seam && /^\d+(?:\.\d+)*(?:[-+][0-9A-Za-z.-]+)?$/.test(seam)) return seam;
  try {
    const v = JSON.parse(fs.readFileSync(path.join(path.resolve(__dirname, '..'), '.claude-plugin', 'plugin.json'), 'utf8')).version;
    return typeof v === 'string' && v.trim() ? v.trim() : '';
  } catch (e) { return ''; }
}
function saveSaid(file, id, keys) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lock = file + '.lock';
  for (let i = 0; i < 200; i++) {
    let fd;
    try { fd = fs.openSync(lock, 'wx'); } catch (e) {
      if (!e || e.code !== 'EEXIST') return false;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > SAID_LOCK_STALE_MS) fs.unlinkSync(lock); } catch (e2) { /* freed meanwhile */ }
      pause(10 + Math.floor(Math.random() * 20));
      continue;
    }
    const temp = file + '.' + process.pid + '.tmp';
    try {
      const said = readSaid(file), now = Date.now();
      // 2026-12-15 (1.5.0 item 32): the version entry being saved stays whatever its age; another version's goes.
      for (const k of Object.keys(said)) {
        if (k === id) continue;
        if (k.startsWith(VERSION_KEY) ? id.startsWith(VERSION_KEY) : !(said[k] && now - said[k].at < SAID_KEEP_MS)) delete said[k];
      }
      const had = said[id] && Array.isArray(said[id].keys) ? said[id].keys : [];
      said[id] = { at: now, keys: [...new Set([...had, ...keys])] };
      fs.writeFileSync(temp, JSON.stringify(said));
      // A rename a reader holds up for a moment (Windows: EPERM, EBUSY) is tried again.
      for (let r = 0; ; r++) {
        try { fs.renameSync(temp, file); break; } catch (e) { if (r >= 20) throw e; pause(20); }
      }
      return true;
    } catch (e) {
      try { fs.unlinkSync(temp); } catch (e2) { /* gone */ }
      return false;
    } finally {
      try { fs.closeSync(fd); } catch (e) { /* closed */ }
      try { fs.unlinkSync(lock); } catch (e) { /* gone */ }
    }
  }
  return false;
}
function retiredLines() {
  const set = new Set(switchRecords(RETIRED_PATTERN).map((r) => r.key));
  const found = RETIRED_KEYS.filter((k) => set.has(k.key.toLowerCase()));
  if (!found.length) return [];
  // 2026-12-15 (1.5.0 item 32): keyed by the plugin version, not the session id (once per version, not once per session).
  const version = pluginVersion();
  const id = version ? VERSION_KEY + version : '';
  const file = path.join(stateDir(), SAID_FILE);
  const said = id ? readSaid(file) : {};
  const before = id && said[id] && Array.isArray(said[id].keys) ? said[id].keys : [];
  const fresh = found.filter((k) => !before.includes(k.key));
  // F21: saved only when the state folder is known to be outside the session's repository (false, never null).
  if (id && fresh.length && insideRepository(stateDir()) === false) {
    try { saveSaid(file, id, [...before, ...fresh.map((k) => k.key)]); } catch (e) { /* not kept: the next start of this session says it again */ }
  }
  return fresh.map((k) => 'Sanad setting ' + k.key + ' is no longer used: ' + k.instead + '.');
}

// 2026-12-10 (owner, plugin PR): what Sanad needs outside its plugin folder (settings, Codex files, the push-lock pointer)
// is placed by scripts/setup.mjs, and it runs here by itself, every session; it writes only what is missing or changed and
// prints only those changes (or an error). Its lines lead the output, also outside a git repository.
// Only when Claude Code started this hook from this plugin (it sets both variables for plugin hooks): a test or a script
// that runs this file by hand never writes into the user's real settings.
const ROOT = path.resolve(__dirname, '..');
function fromHost() {
  const root = process.env.CLAUDE_PLUGIN_ROOT;
  if (!root || !process.env.CLAUDE_PLUGIN_DATA || path.resolve(root) !== ROOT) return false;
  // Review 2026-12-10 (Codex, note 8): only the host's SessionStart event runs it, never a hand run that inherited the
  // plugin's variables.
  return !!input && input.hook_event_name === 'SessionStart';
}
function setupLines() {
  const script = path.join(ROOT, 'scripts', 'setup.mjs');
  if (!fromHost()) return [];
  if (!fs.existsSync(script)) return [];
  const limit = stepLimit(30000, true);
  if (!limit) { skipped.push('setup'); return []; }
  try {
    const out = execFileSync(process.execPath, [script, '--auto', '--quiet'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: limit, windowsHide: true });
    return out.split(/\r?\n/).filter(Boolean).map((l) => 'Sanad ' + l);
  } catch (e) {
    if (e && e.code === 'ETIMEDOUT') skipped.push('setup');
    // A setup stopped for time still names what it already changed.
    const said = String((e.stdout || '') + (e.stderr || '')).split(/\r?\n/).filter(Boolean);
    return said.length ? said.map((l) => 'Sanad ' + l) : ['Sanad SETUP ERROR: ' + (e.message || 'setup.mjs failed').split('\n')[0]];
  }
}
const SELF = path.join(__dirname, 'session-start.js').replace(/\\/g, '/');
const slash = (p) => p.replace(/\\/g, '/');

// 2026-12-11 (owner, plugin PR): setup changes the user's own settings file, so the developer sees it on screen, not only
// the model. Setup writes only a difference, so this is said once. The file is the one setup.mjs writes (same places).
function settingsNotice(setup) {
  const changed = setup.map((l) => /^Sanad SETUP: settings: (.+)$/.exec(l)).find(Boolean);
  if (!changed) return '';
  const home = process.env.SANAD_SETUP_HOME || os.homedir();
  const file = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'settings.json');
  const backup = setup.map((l) => /^Sanad SETUP: backup of \d+ file\(s\) in (.+)$/.exec(l)).find(Boolean);
  // The backup may hold only Codex files (a new settings file): the copy is named only when it is there.
  let copied = false;
  if (backup) {
    const rel = path.relative(home, file);
    const inside = rel && !rel.startsWith('..') && !path.isAbsolute(rel);
    copied = fs.existsSync(inside ? path.join(backup[1], rel) : path.join(backup[1], 'other', 'settings.json'));
  }
  return 'Sanad added to your Claude settings (' + slash(file) + '): ' + changed[1] + '. ' +
    (copied ? 'A copy of the old file is in ' + backup[1] + '.' : 'The file was new, so there is no backup.');
}

// A newer Sanad version: one line, once per version (lib/update-check.cjs), under the same guard as setup.
function updateLine() {
  if (!fromHost()) return '';
  // The check may take its whole 5 s; with less time left it waits for the next session (nothing is recorded).
  if (stepLimit(5000, true) < 5000) { skipped.push('update check'); return ''; }
  try { return require('./lib/update-check.cjs').updateNotice({ root: ROOT, dataDir: process.env.CLAUDE_PLUGIN_DATA }); } catch (e) { return ''; }
}

// Git or Node trouble the shell check cannot see. SANAD_NODE_VERSION replaces the version read, for tests only.
function nodeLine() {
  const seam = process.env.SANAD_NODE_VERSION;
  const version = seam && /^\d+(?:\.\d+)*$/.test(seam) ? seam : process.versions.node;
  if (!(parseInt(version, 10) < 20)) return '';
  return 'Node.js ' + version + ' is older than 20, which Sanad needs: offer the developer the official install command of this system ' +
    '(Windows winget install OpenJS.NodeJS.LTS; macOS brew install node or nodejs.org; Linux the package manager or nodejs.org), run only after a yes.';
}
const GIT_MISSING = 'Git is not installed or not on PATH: Sanad needs it. Offer the official install command ' +
  '(Windows winget install Git.Git; macOS xcode-select --install; Linux the package manager), run only after a yes.';
const GH_MISSING = 'GitHub CLI (gh): not installed — optional; at the PR step Sanad gives the link to open the PR in the browser.';
// The oldest git Sanad works with: 2.38 brought `git merge-tree --write-tree`, the conflict check below.
// SANAD_GIT_VERSION replaces the version read, for tests only.
const GIT_MIN = [2, 38];
function gitOldLine() {
  const seam = process.env.SANAD_GIT_VERSION;
  let version = seam && /^\d+\.\d+/.test(seam) ? seam : '';
  if (!version) {
    const limit = stepLimit(8000, false);
    if (!limit) return '';   // no time to tell: claim nothing
    try { version = (/(\d+\.\d+(?:\.\d+)?)/.exec(execFileSync('git', ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: limit, windowsHide: true })) || [])[1] || ''; } catch { return ''; }
  }
  const [major, minor] = version.split('.').map(Number);
  if (!(major < GIT_MIN[0] || (major === GIT_MIN[0] && minor < GIT_MIN[1]))) return '';
  return `Git ${version} is older than ${GIT_MIN.join('.')}, which Sanad needs (its check for conflicts with the base branch): offer the official update ` +
    '(Windows winget upgrade Git.Git; macOS brew install git or xcode-select --install; Linux the package manager), run only after a yes.';
}

// Without the hook's cwd: a folder that is gone must not read as "git is missing".
function gitRuns() {
  const limit = stepLimit(8000, false);
  if (!limit) { skipped.push('git --version'); return true; }   // no time to tell: never claim git is missing
  try { execFileSync('git', ['--version'], { stdio: 'ignore', timeout: limit, windowsHide: true }); return true; } catch (e) {
    if (e && e.code === 'ETIMEDOUT') { skipped.push('git --version'); return true; }
    return false;
  }
}

// Plain text, as before, when nothing is for the developer's eyes; JSON when something is. A step stopped or not run
// for time is named on the last line.
function emit(lines, notices) {
  const all = skipped.length
    ? [...lines, '(skipped: slow) ' + [...new Set(skipped)].join(', ') + ': stopped or not run, so this session start ends within its time limit.']
    : lines;
  const text = all.length ? all.join('\n') + '\n' : '';
  if (notices.length) {
    process.stdout.write(JSON.stringify({ systemMessage: notices.join('\n'), hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } }));
  } else if (text) {
    process.stdout.write(text);
  }
}

const head = [];      // the lines that lead the output, also outside a git repository
const notices = [];   // what the developer sees on screen; each is in the context too
let emitted = false;
// 2026-12-21 (owner, 1.6.5 item 1): "on SessionStart (compact, resume), when this work tree has an active Sanad task, add
// one short context block": a trial ran about 47 minutes after a compact without `sanad.mjs next`. It leads the output, read
// before the slow steps, and only while Sanad is on for this session (lib/task-resume.cjs).
function resumeBlock() {
  try {
    const off = require('./lib/sanad-off.cjs').isOff({ session_id: input.session_id, cwd });
    if (off.off === true) return [];
  } catch (e) { /* on, as above */ }
  try { return require('./lib/task-resume.cjs').resumeLines(input, cwd, stepLimit(8000, false)); } catch (e) { return []; }
}
try {
  head.push(...resumeBlock());
  const setup = setupLines();
  head.push(...setup);
  const added = settingsNotice(setup);
  if (added) notices.push(added);
  const update = updateLine();
  if (update) { head.push(update); notices.push(update); }
  const oldNode = nodeLine();
  if (oldNode) head.push(oldNode);
  const oldGit = gitOldLine();
  if (oldGit) head.push(oldGit);
  // A retired setting (PR 2 item 8), also outside a git repository: a global one is read there too.
  try { for (const l of retiredLines()) { head.push(l); notices.push(l); } } catch (e) { /* never blocks the start */ }
  if (run('git', ['rev-parse', '--is-inside-work-tree']) !== 'true') {
    if (!gitRuns()) head.push(GIT_MISSING);
    emitted = true;
    emit(head, notices);
    process.exit(0);
  }

  const fetched = succeeds('git', ['fetch', 'origin', '--quiet', '--prune'], 10000, 'git fetch');
  const stale = fetched ? '' : ' (⚠ last fetched state — fetch failed)';
  const branch = run('git', ['rev-parse', '--abbrev-ref', 'HEAD']) || '(detached)';
  const remotes = run('git', ['branch', '-r', '--format=%(refname:short)']).split('\n').map((s) => s.trim());
  // A clone may name its own integration branch (`git config sanad.integration main` on a solo repo).
  const configured = run('git', ['config', '--get', 'sanad.integration']);
  const integ = [configured, 'staging', 'develop', 'dev'].filter(Boolean).find((b) => remotes.includes('origin/' + b)) || null;
  const PROD = /^(main|master|prod|production|release(\/.+)?)$/i;

  const lines = [];
  if (!fetched) lines.push('⚠ git fetch origin failed or timed out — remote comparisons below may be stale; fetch successfully before shipping.');
  // 2026-12-11 (owner, PR 1): with no integration branch, Claude asks the developer once and saves the typed answer, so
  // the next session knows it (skills/gate/scripts/integration.mjs save).
  const saveBase = () => 'node ' + slash(path.join(ROOT, 'skills', 'gate', 'scripts', 'integration.mjs')) + ' save --repo "' +
    slash(run('git', ['rev-parse', '--show-toplevel']) || cwd) + '" --branch <the branch the developer typed>';
  lines.push('Branch: ' + branch + (integ
    ? ' · integration branch: ' + integ
    : ' · ⚠ no staging/develop/dev on origin — before shipping, ask the developer once which branch is the PR base, then save the typed answer: ' + saveBase()));
  for (const l of ownerSwitchLines()) lines.push(l);
  // The stack, read from the repository's own project files (saved; re-read only when one changes). 2026-12-11 (owner,
  // plugin PR): an unknown stack is said too, so the first task asks for the test and build commands.
  const stackScript = path.join(__dirname, '..', 'skills', 'gate', 'scripts', 'stack.mjs');
  const stack = fs.existsSync(stackScript) ? run(process.execPath, [stackScript, '--repo', cwd], 8000, 'stack') : '';
  if (/^Stack: /.test(stack)) lines.push(stack);

  // A read stopped or not run for time claims nothing: no "0 uncommitted", no "never pushed" (re-check 2026-12-11, Codex).
  let mark = skipped.length;
  const status = run('git', ['status', '--porcelain']);
  const dirty = skipped.length > mark ? '(skipped: slow)' : status.split('\n').filter(Boolean).length;
  mark = skipped.length;
  const up = run('git', ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  if (skipped.length > mark) {
    lines.push('Upstream: (skipped: slow) · uncommitted files: ' + dirty);
  } else if (up) {
    const [behind, ahead] = run('git', ['rev-list', '--left-right', '--count', up + '...HEAD']).split(/\s+/);
    lines.push('Upstream ' + up + ': ahead ' + (ahead || 0) + ', behind ' + (behind || 0) + stale + ' · uncommitted files: ' + dirty);
  } else {
    lines.push('No upstream (never pushed) · uncommitted files: ' + dirty);
  }

  if (integ && branch !== integ && branch !== '(detached)') {
    const [behind, ahead] = run('git', ['rev-list', '--left-right', '--count', 'origin/' + integ + '...HEAD']).split(/\s+/);
    // Behind is no reason to merge (2026-11-15: merging an unrelated staging commit made a new tree, and the full
    // suite ran again for it). Only a conflict is: the PR's own checks test the combined code. Nothing is written.
    let note = '';
    if (Number(behind) > 0) {
      const merge = conflictCheck('origin/' + integ);
      note = merge === 0 ? ' — no conflict: no merge needed, the PR checks test the combined code'
        : merge === 1 ? ' — ⚠ conflicts with origin/' + integ + ': merge it into this branch before the ship brief'
          : ' — merge only on a conflict (/ship step 1)';
    }
    lines.push('vs origin/' + integ + ': ahead ' + (ahead || 0) + ', behind ' + (behind || 0) + stale + note);
  }

  if (branch !== '(detached)' && !PROD.test(branch) && branch !== integ) {
    const before = skipped.length;
    const prJson = run('gh', ['pr', 'view', '--json', 'number,state,isDraft,baseRefName,url'], 20000, 'PR lookup');
    // Stopped or not run for time: neither "no PR" nor "gh missing" is known.
    const ghAnswer = prJson || skipped.length > before ? -1 : exitCode('gh', ['--version'], 10000, 'PR lookup');
    if (skipped.length > before) {
      lines.push('PR: (skipped: slow)');
    } else if (prJson) {
      try {
        const pr = JSON.parse(prJson);
        lines.push('PR #' + pr.number + ' ' + pr.state + (pr.isDraft ? ' (draft)' : '') + ' → base ' + pr.baseRefName + ' · ' + pr.url);
        if (pr.state === 'MERGED') {
          lines.push('⚠ PR #' + pr.number + ' is already MERGED — do NOT push more commits to ' + branch +
            '. Start a new branch: git checkout -b <type>/<name> origin/' + (integ || 'staging'));
        } else if (integ && pr.baseRefName !== integ) {
          lines.push('⚠ PR base is ' + pr.baseRefName + ', not ' + integ);
        }
      } catch (e) { lines.push('PR: (could not parse gh output)'); }
    } else if (ghAnswer !== 0) {
      // 2026-12-11 (owner, plugin PR): gh is optional; a missing one is said as such, not as "no PR".
      lines.push(GH_MISSING);
    } else {
      lines.push('PR: none for this branch (or gh unavailable)');
    }
  }

  if (PROD.test(branch) || branch === integ) {
    lines.push('⚠ On shared branch ' + branch + ' — create a feature branch off origin/' + (integ || branch) + ' before editing anything');
  }

  emitted = true;
  emit([...head, 'Session start — git state (auto, ' + SELF + '):', ...lines], notices);
} catch (e) {
  // Fail-open. What setup already changed is still said: it would not be said again.
  if (!emitted) { try { emit(head, notices); } catch (e2) { /* nothing more to do */ } }
}
process.exit(0);
