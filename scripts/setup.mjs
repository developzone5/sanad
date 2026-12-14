#!/usr/bin/env node
// setup.mjs — places what Sanad needs outside its plugin folder. Safe to run again; it writes only a difference.
//
// 2026-12-10 (owner, plugin PR, Part 1): a plugin cannot carry the permission settings, nor the Codex role files.
// This step places them, and session-start.js runs it by itself when something is missing or the plugin changed.
//   1. ~/.claude/settings.json: the keys of the plugin's settings.json (permissions.allow/deny/ask, attribution,
//      skipWorkflowUsageWarning) are merged key by key. A list gets the missing items and loses none. Every other key
//      stays as it is. A backup is written before the file changes.
//      2026-12-11 (owner): no general effort setting is written (effortLevel, modelSettings): each role keeps its model and
//      effort in its own file (agents/*.md, skills/sanad-implementation/SKILL.md `effort: xhigh`). A machine that already
//      has them keeps them as they are: this step never removes or changes a key it does not own.
//   2. Codex (only when ~/.codex exists): codex/agents/*.toml → ~/.codex/agents/, codex/skills/** → ~/.agents/skills/,
//      with ${CLAUDE_PLUGIN_ROOT} written as the plugin's folder; the keys of codex/config.example.toml merged into
//      ~/.codex/config.toml. A file this step placed before and the plugin no longer has is removed.
//   3. The root pointer (<plugin data>/root), read by the git pre-push shim of push-lock.cjs.
//   4. Windows: the Docker tasks (scripts/docker/register-tasks.ps1), again when the plugin folder changed. Each task is
//      made only where its condition holds (the idle task: <home>/.claude/docker-idle.json; the app task: Docker
//      Desktop); with no condition met nothing is due and PowerShell is not started.
// Steps 2 to 4 point outside files at this folder, so they run only for the installed plugin (a folder under
// <claude home>/plugins/cache). A folder loaded with --plugin-dir changes settings only when run by hand, and says so;
// at a session start (--auto) it changes nothing. Nothing is written into a project repository.
//
//   node setup.mjs            place what is missing or changed; prints one line per change
//   node setup.mjs --check    change nothing; exit 1 and name each change that is due, exit 0 when nothing is due
//   node setup.mjs --quiet    print only changes and errors
//   node setup.mjs --auto     what session-start.js runs: as above for the installed plugin; for a --plugin-dir folder it
//                             changes nothing and only names what is due (exit 0)
// Test seams: SANAD_SETUP_HOME (the user's home), CLAUDE_CONFIG_DIR (the Claude home), CLAUDE_PLUGIN_DATA,
// SANAD_SETUP_INSTALLED=1|0 (treat this folder as the installed plugin or not), SANAD_SETUP_NO_TASKS=1. No seam names
// another script to run: the task script is always this folder's own (review 2026-12-10, Codex re-check note 1).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SETTINGS_KEYS = ['permissions', 'attribution', 'skipWorkflowUsageWarning'];

export function places(env = process.env) {
  const home = env.SANAD_SETUP_HOME || os.homedir();
  const claude = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const data = env.CLAUDE_PLUGIN_DATA || path.join(claude, 'plugins', 'data', 'sanad-sanad');
  const installed = env.SANAD_SETUP_INSTALLED === '1' ? true : env.SANAD_SETUP_INSTALLED === '0' ? false
    : isInside(ROOT, path.join(claude, 'plugins', 'cache'));
  return { home, claude, data, installed, codex: path.join(home, '.codex'), agents: path.join(home, '.agents', 'skills') };
}

function isInside(child, parent) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

const slashRoot = () => ROOT.replace(/\\/g, '/');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
const textHash = (text) => crypto.createHash('sha256').update(text).digest('hex');

// ---- 1. settings ---------------------------------------------------------------------------------------------------

/** The settings Sanad owns, from the plugin's settings.json (its hooks live in hooks/hooks.json, never here). */
export function wantedSettings(root = ROOT) {
  const src = readJson(path.join(root, 'settings.json'));
  const out = {};
  for (const k of SETTINGS_KEYS) if (k in src) out[k] = src[k];
  return out;
}

/** Merge `want` into `have` key by key; lists get the missing items. Returns { value, changes: [dotted keys] }. */
export function mergeSettings(have, want, prefix = '') {
  const value = have && typeof have === 'object' && !Array.isArray(have) ? { ...have } : {};
  const changes = [];
  for (const [k, w] of Object.entries(want)) {
    const key = prefix ? `${prefix}.${k}` : k;
    const h = value[k];
    if (Array.isArray(w)) {
      const list = Array.isArray(h) ? [...h] : [];
      const add = w.filter((x) => !list.some((y) => JSON.stringify(y) === JSON.stringify(x)));
      if (add.length || !Array.isArray(h)) { value[k] = [...list, ...add]; changes.push(`${key} (+${add.length})`); }
    } else if (w && typeof w === 'object') {
      const sub = mergeSettings(h, w, key);
      if (sub.changes.length) { value[k] = sub.value; changes.push(...sub.changes); }
    } else if (h !== w) {
      value[k] = w;
      changes.push(key);
    }
  }
  return { value, changes };
}

// 2026-12-11 (owner, PR 1 item 7): AI attribution is the owner's setting. With `git config --global sanad.attribution
// allow`, setup leaves the user's attribution settings as they are instead of blanking them each start. Read from the
// global git config files themselves (no git process: setup starts no program by a bare name), in the home setup
// uses: $GIT_CONFIG_GLOBAL alone (outside a test home), else $XDG_CONFIG_HOME/git/config (or ~/.config/git/config)
// and then ~/.gitconfig; the last value wins, as in git. A value set only through an [include] file is not read: then
// setup keeps its default and blanks the settings, as before.
/** The last value of `section.key` in a git config text ('' when it is not set). Section and key ignore case. */
export function gitConfigValue(text, section, key) {
  let inSection = false, value = '';
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/^\s+/, '');
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const head = /^\[\s*([A-Za-z0-9.-]+)\s*(?:"[^"]*")?\s*\]/.exec(line);
    if (head) { inSection = head[1].toLowerCase() === section.toLowerCase() && !/"/.test(line.slice(0, line.indexOf(']'))); continue; }
    if (!inSection) continue;
    const kv = /^([A-Za-z][A-Za-z0-9-]*)\s*(?:=\s*(.*))?$/.exec(line);
    if (!kv || kv[1].toLowerCase() !== key.toLowerCase()) continue;
    let v = kv[2] === undefined ? 'true' : kv[2];
    const q = /^"((?:[^"\\]|\\.)*)"/.exec(v);
    v = q ? q[1] : v.replace(/\s[#;].*$/, '');
    value = v.trim();
  }
  return value;
}
export function globalGitConfigFiles(env, p) {
  const testHome = !!env.SANAD_SETUP_HOME;
  if (!testHome && env.GIT_CONFIG_GLOBAL) return [env.GIT_CONFIG_GLOBAL];   // git then reads that file alone
  const xdg = !testHome && env.XDG_CONFIG_HOME ? env.XDG_CONFIG_HOME : path.join(p.home, '.config');
  // git reads the XDG file first, so a value in ~/.gitconfig wins.
  return [path.join(xdg, 'git', 'config'), path.join(p.home, '.gitconfig')];
}
export function attributionAllowed(env, p) {
  let value = '';
  for (const f of globalGitConfigFiles(env, p)) {
    let text = '';
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    const v = gitConfigValue(text, 'sanad', 'attribution');
    if (v) value = v;
  }
  return value.toLowerCase() === 'allow';
}

function settingsStep(p, plan, env = process.env) {
  const file = path.join(p.claude, 'settings.json');
  let have = {};
  if (fs.existsSync(file)) {
    try { have = readJson(file); } catch (e) {
      plan.errors.push(`${file} is not valid JSON (${e.message}); nothing was changed in it`);
      return;
    }
  }
  const want = wantedSettings();
  if (attributionAllowed(env, p)) delete want.attribution;
  const { value, changes } = mergeSettings(have, want);
  if (changes.length) plan.writes.push({ file, text: JSON.stringify(value, null, 2) + '\n', why: `settings: ${changes.join(', ')}`, backup: fs.existsSync(file) });
}

// ---- 2. Codex ------------------------------------------------------------------------------------------------------

const withRoot = (text) => text.split('${CLAUDE_PLUGIN_ROOT}').join(slashRoot());

function filesUnder(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => path.relative(dir, path.join(d.parentPath ?? d.path, d.name)));
}

// A `[table]` or `[[array.table]]` header line, with or without a comment after it (review 2026-12-10, Codex note 4:
// `[agents] # mine` was missed, and a second `[agents]` table was added; re-check note 12: an `[[array]]` header was not
// seen as the end of the table before it). An array table's name ends in `[]`, so no wanted key is ever put in one.
const TABLE_HEADER = /^(?:\[\[\s*([^\[\]]+?)\s*\]\]|\[\s*([^\[\]]+?)\s*\])\s*(?:#.*)?$/;
const tableOf = (m) => (m[1] !== undefined ? m[1] + '[]' : m[2]);

/** Top-level `key = value` lines and `[table]` keys of a small TOML file: [{ table, key, line }]. */
function tomlKeys(text) {
  const out = [];
  let table = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const t = TABLE_HEADER.exec(line);
    if (t) { table = tableOf(t); continue; }
    const kv = /^([A-Za-z0-9_.-]+)\s*=/.exec(line);
    if (kv) out.push({ table, key: kv[1], line });
  }
  return out;
}

/** Sets each wanted key in a TOML text, in its table; adds the table at the end when it is missing. */
export function mergeToml(text, wanted) {
  let lines = text.replace(/\r\n/g, '\n').split('\n');
  const changes = [];
  const conflicts = [];
  for (const w of wanted) {
    // Re-check 2, note 13: a file that holds `[[agents]]` cannot also hold `[agents]` (invalid TOML): the key is left out.
    if (w.table && lines.some((l) => { const t = TABLE_HEADER.exec(l.trim()); return t && tableOf(t) === w.table + '[]'; })) {
      conflicts.push(`${w.table}.${w.key}`);
      continue;
    }
    let table = '';
    let start = -1;          // index of the first line of the table's body (top level: 0)
    let end = lines.length;  // index of the next table header
    let at = -1;
    if (!w.table) start = 0;
    for (let i = 0; i < lines.length; i++) {
      const s = lines[i].trim();
      const t = TABLE_HEADER.exec(s);
      if (t) {
        if (table === w.table && start >= 0 && end === lines.length) end = i;
        table = tableOf(t);
        if (table === w.table && start < 0) start = i + 1;
        continue;
      }
      if (table === w.table && new RegExp(`^${w.key.replace(/[.-]/g, '\\$&')}\\s*=`).test(s)) at = i;
    }
    if (at >= 0) {
      if (lines[at].trim() !== w.line) { lines[at] = w.line; changes.push(`${w.table ? w.table + '.' : ''}${w.key}`); }
    } else if (start >= 0) {
      const firstTable = lines.findIndex((l) => /^\s*\[/.test(l));
      const pos = w.table ? end : (firstTable < 0 ? lines.length : firstTable);
      lines.splice(pos, 0, w.line);
      changes.push(`${w.table ? w.table + '.' : ''}${w.key}`);
    } else {
      if (lines.length && lines[lines.length - 1] !== '') lines.push('');
      lines.push(`[${w.table}]`, w.line);
      changes.push(`${w.table}.${w.key}`);
    }
  }
  let out = lines.join('\n');
  if (!out.endsWith('\n')) out += '\n';
  return { text: out, changes, conflicts };
}

function codexStep(p, plan, manifest) {
  if (!fs.existsSync(p.codex)) { plan.notes.push('Codex: ~/.codex not found, Codex files skipped'); return; }
  const placed = [];
  const placedHash = {};
  // Windows file names ignore case (re-check 2, note 7): `A.md` recorded and `a.md` placed are the same file.
  const key = (f) => (process.platform === 'win32' ? path.resolve(f).toLowerCase() : path.resolve(f));
  const ownedBefore = new Set((manifest.placed || []).filter((f) => manifest.placedHash && manifest.placedHash[f]).map(key));
  const place = (srcDir, destDir, filter) => {
    for (const rel of filesUnder(srcDir).filter(filter)) {
      const dest = path.join(destDir, rel);
      const text = withRoot(fs.readFileSync(path.join(srcDir, rel), 'utf8'));
      const same = fs.existsSync(dest) && fs.statSync(dest).isFile() && fs.readFileSync(dest, 'utf8') === text;
      if (!same) plan.writes.push({ file: dest, text, why: `Codex: ${path.relative(p.home, dest).replace(/\\/g, '/')}`, backup: fs.existsSync(dest) });
      // Re-check 2, note 4: a file is recorded as setup's own only when setup writes it now or wrote it before; an equal
      // file another tool put there first stays that tool's, and a later update never removes it.
      if (!same || ownedBefore.has(key(dest))) { placed.push(dest); placedHash[dest] = textHash(text); }
    }
  };
  place(path.join(ROOT, 'codex', 'agents'), path.join(p.codex, 'agents'), (f) => f.endsWith('.toml'));
  place(path.join(ROOT, 'codex', 'skills'), p.agents, () => true);
  // A file placed before that the plugin no longer has. Review 2026-12-10 (Codex, note 1 and re-check notes 2 and 5): it
  // is removed only when it is still the file this step wrote (the same content hash, so not a file another tool or the
  // user put there since), and only inside the two folders this step places into, followed through any link.
  const real = (f) => { try { return fs.realpathSync.native(f); } catch { return null; } };
  const within = (f, dir) => { const rf = real(path.dirname(f)), rd = real(dir); return !!rf && !!rd && (rf === rd || isInside(rf, rd)); };
  const ours = (f) => typeof f === 'string' && path.isAbsolute(f) && (within(f, path.join(p.codex, 'agents')) || within(f, p.agents));
  const oldHash = manifest.placedHash || {};
  const placedNow = new Set(placed.map(key));
  const wantedNow = new Set(plan.writes.map((w) => key(w.file)));
  for (const old of manifest.placed || []) {
    if (placedNow.has(key(old)) || wantedNow.has(key(old)) || !ours(old) || !oldHash[old] || !fs.existsSync(old)) continue;
    // Re-check 2, note 8: only a plain file is read and removed; a link or a folder in its place stays.
    const st = fs.lstatSync(old);
    if (st.isSymbolicLink() || !st.isFile()) continue;
    if (textHash(fs.readFileSync(old, 'utf8')) !== oldHash[old]) continue;
    plan.removes.push({ file: old, why: `Codex: no longer in the plugin: ${old}` });
  }
  plan.placed = placed;
  plan.placedHash = placedHash;
  const example = path.join(ROOT, 'codex', 'config.example.toml');
  if (fs.existsSync(example)) {
    const file = path.join(p.codex, 'config.toml');
    const have = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const { text, changes, conflicts } = mergeToml(have, tomlKeys(fs.readFileSync(example, 'utf8')));
    if (conflicts.length) plan.notes.push(`Codex config: not set, because ${file.replace(/\\/g, '/')} has an array table of the same name: ${conflicts.join(', ')}`);
    if (changes.length) plan.writes.push({ file, text, why: `Codex config: ${changes.join(', ')}`, backup: fs.existsSync(file) });
  }
}

// ---- 3 and 4. pointer, Windows tasks -------------------------------------------------------------------------------

function pointerStep(p, plan) {
  const file = path.join(p.data, 'root');
  const text = slashRoot() + '\n';
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) plan.writes.push({ file, text, why: 'push-lock pointer: the plugin folder', backup: false });
}

const TASK_SCRIPT = path.join(ROOT, 'scripts', 'docker', 'register-tasks.ps1');
/** The tasks register-tasks.ps1 makes, read from the script itself: [{ name, ifApp, ifConfig }]. ifApp: the task is made
 *  only when the Docker app exists (the script's `if (Test-Path $app)` around it); ifConfig: only when the machine has
 *  docker-idle.json as a file (`if (Test-Path $config -PathType Leaf)`). A `}` alone at the start of a line closes the block. */
export function taskNames(text) {
  const out = [];
  let guard = null;
  for (const line of String(text).split(/\r?\n/)) {
    const g = /^\s*if\s*\(\s*Test-Path\s+\$(app|config)(?:\s+-PathType\s+Leaf)?\s*\)/i.exec(line);
    if (g) guard = g[1].toLowerCase();
    else if (/^\}\s*$/.test(line)) guard = null;
    const m = /-TaskName\s+'([^']+)'/.exec(line);
    if (m) out.push({ name: m[1], ifApp: guard === 'app', ifConfig: guard === 'config' });
  }
  return out;
}
/** The file idle-stop.ps1 reads (`~\.claude\docker-idle.json`, no file = do nothing); the idle task is made only with it. */
export const idleConfigFile = (p) => path.join(p.home, '.claude', 'docker-idle.json');
/** True only for a file: a folder of the same name is no config (review 2026-12-11, Codex). */
export const isFile = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };
/** Whether the task registration is due, from the facts alone (2026-12-11, owner: a machine gets only the tasks whose
 *  condition holds). names: taskNames() of the script; app, config: whether the Docker app and docker-idle.json exist;
 *  tasksRoot: the folder the tasks were last registered for; root: this plugin folder; lookup(name): the registered
 *  task's definition (schtasks /XML), or null for any answer but "there" (missing, a timeout, an error). */
export function tasksDue({ names, app, config, tasksRoot, root, lookup }) {
  if (!names.length) return true;
  const wanted = names.filter((t) => (!t.ifApp || app) && (!t.ifConfig || config));
  if (!wanted.length) return false;
  if (tasksRoot !== root) return true;
  // Review 2026-12-10 (Codex, note 6 and re-check notes 10 and 11): every task the script makes must still be there.
  // Re-check 2, note 9: a task that runs a script of another folder (a removed copy) is due again too.
  for (const t of wanted) {
    const xml = lookup(t.name);
    if (xml === null || xml === undefined) return true;
    if (taskScripts(xml).some((f) => !isInside(f, root))) return true;
  }
  return false;
}
// 2026-12-10 (owner, after a test run of the old code re-pointed the real "Sanad Docker Idle Stop" task): a test or a
// proof run never registers or changes a real task. Under a test (node --test sets NODE_TEST_CONTEXT for every process it
// starts) or with a test home, only tasks named "Sanad Test …" may be registered; any other name refuses the step.
export const TEST_TASK_PREFIX = 'Sanad Test ';
/** What a task script would change that is no test task: real names, and any task command whose name is not written
 *  on its own line as -TaskName '<name>' (a name in a variable, schtasks, Set- or Unregister-ScheduledTask). */
export function notTestTasks(text) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    const code = line.replace(/^\s*#.*$/, '');
    if (/\b(?:schtasks|Set-ScheduledTask|Unregister-ScheduledTask|Disable-ScheduledTask|Enable-ScheduledTask|Start-ScheduledTask|Stop-ScheduledTask|Schedule\.Service|RegisterTaskDefinition)\b/i.test(code)) out.push(`(a task command: ${code.trim().slice(0, 60)})`);
    const registers = (code.match(/\bRegister-ScheduledTask\b/gi) || []).length;
    const named = (code.match(/-TaskName\s+'[^']+'/g) || []).length;
    // Re-check 2, note 2: one registration per line, with its own literal name; two on one line are refused.
    if (registers > 1 || named > 1) out.push('(more than one task on one line)');
    else if (registers && !named) out.push('(a task whose name the script does not give as -TaskName \'…\')');
  }
  for (const t of taskNames(text)) if (!t.name.startsWith(TEST_TASK_PREFIX)) out.push(t.name);
  if (!taskNames(text).length) out.push('(no task name in the script)');
  return out;
}
export const underTest = (env) => !!(env.NODE_TEST_CONTEXT || env.SANAD_SETUP_HOME || env.SANAD_SETUP_INSTALLED);
/** Real tasks are touched only by the plugin installed in the Claude home's plugin cache, outside any test (re-check 2,
 *  note 1: a proof run outside node --test, or a checkout or copy of the plugin, never registers a real task). */
export const mayTouchRealTasks = (env, p) => !underTest(env) && isInside(ROOT, path.join(p.claude, 'plugins', 'cache'));
// Windows programs by their full path (re-check 2, note 3): a bare name is looked up in the current folder first, so a
// project folder could hold its own schtasks.exe or powershell.exe.
const SYSTEM32 = () => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const SCHTASKS = () => path.join(SYSTEM32(), 'schtasks.exe');
const POWERSHELL = () => path.join(SYSTEM32(), 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const DOCKER_APP = () => path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Docker', 'Docker', 'Docker Desktop.exe');
/** The .ps1 files a task definition (schtasks /XML) runs. */
export function taskScripts(xml) {
  const text = String(xml || '').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  return [...text.matchAll(/([A-Za-z]:\\[^"<>|]*?\.ps1)\b/gi)].map((m) => m[1]);
}
// 2026-12-11 (owner, PR #108 open item 9): an idle task registered before PR #108, on a machine without
// docker-idle.json, stays registered: register-tasks.ps1 now skips it but never removes it. These are the tasks to
// remove: a task of the script whose condition fails (no Docker app, or no docker-idle.json file) and whose registered
// action runs scripts\docker\idle-stop.ps1 (of this folder or an older copy). Only that script: a task of the same name
// that runs anything else is the user's own and stays. lookup(name) as in tasksDue (null = not registered).
const IDLE_STOP = /[\\/]scripts[\\/]docker[\\/]idle-stop\.ps1$/i;
// 2026-12-12 (Codex review PR 109 F10): a stale task is judged by what it runs, never by any path in its definition. A
// user's task whose description (or any other field) only names idle-stop.ps1 was deleted. Now each <Exec> action of
// the definition is read: the script it runs is its <Command> when that is a .ps1 file, else the -File argument of its
// <Arguments> (register-tasks.ps1: conhost.exe --headless powershell.exe ... -File "<folder>\scripts\docker\idle-stop.ps1").
// 2026-12-12 (Codex re-check PR 109 N1): an action was read by its -File argument alone, whatever program ran it, so a
// user's `C:\Tools\backup.exe -File "…\scripts\docker\idle-stop.ps1"` task was deleted. An action runs a script only when
// its program is PowerShell (powershell.exe or pwsh.exe), directly or as register-tasks.ps1 starts it (conhost.exe
// --headless powershell.exe …), and the script is PowerShell's own -File argument. Any other program runs none (null).
const POWERSHELL_EXE = /^(?:powershell|pwsh)(?:\.exe)?$/i;
const programName = (p) => String(p || '').replace(/^"(.*)"$/, '$1').split(/[\\/]/).pop();
/** The words of a command line: runs of non-space characters, a "…" group kept whole (its quotes taken off). */
const argWords = (s) => [...String(s || '').matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
/** The script each <Exec> action of a task definition (schtasks /XML) runs, in order; null for an action that runs none. */
export function actionScripts(xml) {
  const decode = (s) => String(s || '').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();
  const field = (body, tag) => { const m = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(body); return m ? decode(m[1]) : ''; };
  return [...String(xml || '').matchAll(/<Exec\b[^>]*>([\s\S]*?)<\/Exec>/gi)].map(([, body]) => {
    let args = argWords(field(body, 'Arguments'));
    if (/^conhost(?:\.exe)?$/i.test(programName(field(body, 'Command')))) {
      while (args.length && /^--/.test(args[0])) args = args.slice(1);
      if (!args.length || !POWERSHELL_EXE.test(programName(args[0]))) return null;
      args = args.slice(1);
    } else if (!POWERSHELL_EXE.test(programName(field(body, 'Command')))) return null;
    // PowerShell's own options up to -File; a -Command (or an encoded one) before it runs no script file.
    for (let i = 0; i < args.length; i++) {
      if (/^-(?:c|command|e|ec|encodedcommand)$/i.test(args[i])) return null;
      if (/^-file$/i.test(args[i])) return args[i + 1] || null;
    }
    return null;
  });
}
export function staleTasks({ names, app, config, lookup }) {
  const out = [];
  for (const t of names || []) {
    if (!((t.ifApp && !app) || (t.ifConfig && !config))) continue;
    const xml = lookup(t.name);
    if (xml === null || xml === undefined) continue;
    // F10: every action of the task runs Sanad's idle-stop.ps1; a task with any other action is the user's and stays.
    const runs = actionScripts(xml);
    if (runs.length && runs.every((f) => f && IDLE_STOP.test(f))) out.push(t.name);
  }
  return out;
}
// 2026-12-12 (Codex review PR 109 F29): whether the stale-task check runs, from the setup record alone. It was also
// skipped once the registration had pointed the tasks at this folder (tasksRoot), so a removal that failed in the same
// run as a successful registration was never tried again. staleRoot is written only when every removal succeeded (run()),
// so the check comes again until it does, independently of the registration.
/** True until a stale-task check for `root` has removed every stale task (manifest.staleRoot === root). */
export const staleCheckDue = (manifest, root) => (manifest || {}).staleRoot !== root;
function tasksStep(p, plan, manifest, env) {
  if (process.platform !== 'win32' || env.SANAD_SETUP_NO_TASKS === '1') return;
  // An unreadable script makes the registration due; running it again is safe and reports its own failure.
  let names = [];
  try { names = taskNames(fs.readFileSync(TASK_SCRIPT, 'utf8')); } catch { plan.tasks = true; return; }
  const lookup = (name) => {
    const q = spawnSync(SCHTASKS(), ['/Query', '/TN', name, '/XML'], { encoding: 'utf8', cwd: ROOT, timeout: 10000, windowsHide: true });
    return q.status === 0 ? String(q.stdout || '') : null;
  };
  const app = fs.existsSync(DOCKER_APP()), config = isFile(idleConfigFile(p));
  plan.tasks = tasksDue({ names, app, config, tasksRoot: manifest.tasksRoot, root: slashRoot(), lookup });
  // Item 9: looked for once per plugin update (a new plugin folder), never at every start.
  if (staleCheckDue(manifest, slashRoot())) {
    plan.staleChecked = true;
    plan.stale = staleTasks({ names, app, config, lookup });
  }
}

// ---- the run -------------------------------------------------------------------------------------------------------

/** The source hash: when the plugin's files that setup places change, setup runs again. */
export function sourceHash(root = ROOT) {
  const h = crypto.createHash('sha256');
  const add = (rel) => { const f = path.join(root, rel); if (fs.existsSync(f)) h.update(rel + '\0' + fs.readFileSync(f)); };
  add('settings.json');
  add('codex/config.example.toml');
  for (const dir of ['codex/agents', 'codex/skills']) for (const rel of filesUnder(path.join(root, dir)).sort()) add(path.join(dir, rel));
  h.update(slashRoot());
  return h.digest('hex');
}

function readManifest(p) {
  try { return readJson(path.join(p.data, 'setup.json')); } catch { return {}; }
}

export function plan(env = process.env) {
  const p = places(env);
  const manifest = readManifest(p);
  const out = { places: p, writes: [], removes: [], notes: [], errors: [], tasks: false, stale: [], staleChecked: false, placed: manifest.placed || [], placedHash: manifest.placedHash || {} };
  settingsStep(p, out, env);
  if (p.installed) {
    codexStep(p, out, manifest);
    pointerStep(p, out);
    tasksStep(p, out, manifest, env);
  } else {
    out.notes.push('this plugin folder is not the installed one (loaded with --plugin-dir): settings only; Codex files, the push-lock pointer and the Windows tasks stay with the installed plugin');
  }
  return out;
}

/** True when the last setup ran on this same plugin folder and sources, and every file it placed is still there. */
export function upToDate(env = process.env) {
  const p = places(env);
  const m = readManifest(p);
  if (m.hash !== sourceHash()) return false;
  const pl = plan(env);
  return !pl.writes.length && !pl.removes.length && !pl.tasks && !pl.stale.length && !pl.errors.length;
}

function writeFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.sanad-${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

export function run(args = [], env = process.env, log = console.log) {
  const check = args.includes('--check');
  const quiet = args.includes('--quiet');
  const pl = plan(env);
  const p = pl.places;
  for (const e of pl.errors) log(`SETUP ERROR: ${e}`);
  const due = [...pl.writes.map((w) => w.why), ...pl.removes.map((r) => r.why), ...(pl.tasks ? ['Windows: the Docker tasks point at this plugin folder'] : []), ...pl.stale.map((n) => `Windows: remove the task "${n}" (its condition no longer holds)`)];
  // 2026-12-10 (plugin PR): the session start runs setup by itself (--auto). For a folder loaded with --plugin-dir (a
  // branch being tried) it writes nothing: a try never changes the user's settings. It only names what is due.
  if (args.includes('--auto') && !p.installed) {
    for (const d of due) log(`DUE: ${d} (a --plugin-dir folder changes nothing by itself; run node ${slashRoot()}/scripts/setup.mjs to apply)`);
    return 0;
  }
  if (check) {
    for (const d of due) log(`DUE: ${d}`);
    if (!due.length && !pl.errors.length) log('SETUP: nothing to change');
    return due.length || pl.errors.length ? 1 : 0;
  }
  const backups = path.join(p.claude, 'backups', `sanad-setup-${stamp()}`);
  const backedUp = [];
  for (const w of [...pl.writes, ...pl.removes]) {
    if (w.backup === false || !fs.existsSync(w.file)) continue;
    const rel = path.relative(p.home, w.file);
    const dest = rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? path.join(backups, rel) : path.join(backups, 'other', path.basename(w.file));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(w.file, dest);
    backedUp.push(w.file);
  }
  for (const w of pl.writes) { writeFile(w.file, w.text); log(`SETUP: ${w.why}`); }
  for (const r of pl.removes) { fs.rmSync(r.file, { force: true }); log(`SETUP: removed ${r.why}`); }
  let tasksRoot = readManifest(p).tasksRoot;
  let failed = false;
  let realNames = [];
  if (pl.tasks && !mayTouchRealTasks(env, p)) {
    try { realNames = notTestTasks(fs.readFileSync(TASK_SCRIPT, 'utf8')); } catch { realNames = ['(unreadable task script)']; }
  }
  if (pl.tasks && realNames.length) {
    failed = true;
    log(`SETUP ERROR: a test, or a plugin folder that is not the installed one, may register only tasks named "${TEST_TASK_PREFIX}…"; refused: ${realNames.join(', ')}. Nothing was registered.`);
  } else if (pl.tasks) {
    const r = spawnSync(POWERSHELL(), ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', TASK_SCRIPT], { encoding: 'utf8', cwd: ROOT, timeout: 60000, windowsHide: true });
    if (r.status === 0) { tasksRoot = slashRoot(); log('SETUP: Windows Docker tasks point at this plugin folder'); }
    else {
      // Review 2026-12-10 (Codex, note 7): a failed registration is a failed setup (exit 1), never a quiet success.
      failed = true;
      log(`SETUP ERROR: register-tasks.ps1 failed (${(r.stderr || r.error?.message || `exit ${r.status}`).trim().split(/\r?\n/)[0].trim()}); it runs again next time`);
    }
  }
  // Item 9: a stale task is deleted only where a real task may be touched (the installed plugin, outside any test).
  let staleRoot = readManifest(p).staleRoot;
  if (pl.staleChecked) {
    let removed = true;
    if (pl.stale.length && !mayTouchRealTasks(env, p)) {
      removed = false;
      log(`SETUP: a test, or a plugin folder that is not the installed one, removes no task; not removed: ${pl.stale.join(', ')}`);
    } else {
      for (const name of pl.stale) {
        const r = spawnSync(SCHTASKS(), ['/Delete', '/TN', name, '/F'], { encoding: 'utf8', cwd: ROOT, timeout: 10000, windowsHide: true });
        if (r.status === 0) log(`SETUP: removed the Windows task "${name}" (its condition no longer holds)`);
        else {
          removed = false; failed = true;
          log(`SETUP ERROR: could not remove the Windows task "${name}" (${(r.stderr || r.error?.message || `exit ${r.status}`).trim().split(/\r?\n/)[0].trim()}); it is tried again next time`);
        }
      }
    }
    if (removed) staleRoot = slashRoot();
  }
  if (backedUp.length) log(`SETUP: backup of ${backedUp.length} file(s) in ${backups.replace(/\\/g, '/')}`);
  if (pl.writes.some((w) => w.file === path.join(p.claude, 'settings.json'))) log('SETUP: the settings apply from the next session');
  if (!quiet) for (const n of pl.notes) log(`SETUP: ${n}`);
  const before = readManifest(p);
  if (!pl.errors.length && (due.length || before.hash !== sourceHash() || before.tasksRoot !== tasksRoot || before.staleRoot !== staleRoot)) {
    writeFile(path.join(p.data, 'setup.json'), JSON.stringify({ hash: sourceHash(), root: slashRoot(), placed: p.installed ? pl.placed : (readManifest(p).placed || []), placedHash: p.installed ? pl.placedHash : (readManifest(p).placedHash || {}), tasksRoot, ...(staleRoot ? { staleRoot } : {}), at: new Date().toISOString() }, null, 2) + '\n');
  }
  if (!due.length && !quiet) log('SETUP: nothing to change');
  return pl.errors.length || failed ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = run(process.argv.slice(2));
