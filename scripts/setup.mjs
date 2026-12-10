#!/usr/bin/env node
// setup.mjs — places what Sanad needs outside its plugin folder. Safe to run again; it writes only a difference.
//
// 2026-12-10 (owner, plugin PR, Part 1): a plugin cannot carry the effort and permission settings, nor the Codex role files.
// This step places them, and session-start.js runs it by itself when something is missing or the plugin changed.
//   1. ~/.claude/settings.json: the keys of the plugin's settings.json (effortLevel, modelSettings.<model>.effortLevel,
//      permissions.allow/deny/ask, attribution, skipWorkflowUsageWarning) are merged key by key. A list gets the missing
//      items and loses none. Every other key stays as it is. A backup is written before the file changes.
//   2. Codex (only when ~/.codex exists): codex/agents/*.toml → ~/.codex/agents/, codex/skills/** → ~/.agents/skills/,
//      with ${CLAUDE_PLUGIN_ROOT} written as the plugin's folder; the keys of codex/config.example.toml merged into
//      ~/.codex/config.toml. A file this step placed before and the plugin no longer has is removed.
//   3. The root pointer (<plugin data>/root), read by the git pre-push shim of push-lock.cjs.
//   4. Windows: the two Docker tasks (scripts/docker/register-tasks.ps1), again when the plugin folder changed.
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
// SANAD_SETUP_INSTALLED=1|0 (treat this folder as the installed plugin or not), SANAD_SETUP_NO_TASKS=1.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SETTINGS_KEYS = ['effortLevel', 'modelSettings', 'permissions', 'attribution', 'skipWorkflowUsageWarning'];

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

function settingsStep(p, plan) {
  const file = path.join(p.claude, 'settings.json');
  let have = {};
  if (fs.existsSync(file)) {
    try { have = readJson(file); } catch (e) {
      plan.errors.push(`${file} is not valid JSON (${e.message}); nothing was changed in it`);
      return;
    }
  }
  const { value, changes } = mergeSettings(have, wantedSettings());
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

/** Top-level `key = value` lines and `[table]` keys of a small TOML file: [{ table, key, line }]. */
function tomlKeys(text) {
  const out = [];
  let table = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const t = /^\[([^\]]+)\]$/.exec(line);
    if (t) { table = t[1].trim(); continue; }
    const kv = /^([A-Za-z0-9_.-]+)\s*=/.exec(line);
    if (kv) out.push({ table, key: kv[1], line });
  }
  return out;
}

/** Sets each wanted key in a TOML text, in its table; adds the table at the end when it is missing. */
export function mergeToml(text, wanted) {
  let lines = text.replace(/\r\n/g, '\n').split('\n');
  const changes = [];
  for (const w of wanted) {
    let table = '';
    let start = -1;          // index of the first line of the table's body (top level: 0)
    let end = lines.length;  // index of the next table header
    let at = -1;
    if (!w.table) start = 0;
    for (let i = 0; i < lines.length; i++) {
      const s = lines[i].trim();
      const t = /^\[([^\]]+)\]$/.exec(s);
      if (t) {
        if (table === w.table && start >= 0 && end === lines.length) end = i;
        table = t[1].trim();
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
  return { text: out, changes };
}

function codexStep(p, plan, manifest) {
  if (!fs.existsSync(p.codex)) { plan.notes.push('Codex: ~/.codex not found, Codex files skipped'); return; }
  const placed = [];
  const place = (srcDir, destDir, filter) => {
    for (const rel of filesUnder(srcDir).filter(filter)) {
      const dest = path.join(destDir, rel);
      const text = withRoot(fs.readFileSync(path.join(srcDir, rel), 'utf8'));
      placed.push(dest);
      if (!fs.existsSync(dest) || fs.readFileSync(dest, 'utf8') !== text) plan.writes.push({ file: dest, text, why: `Codex: ${path.relative(p.home, dest).replace(/\\/g, '/')}`, backup: fs.existsSync(dest) });
    }
  };
  place(path.join(ROOT, 'codex', 'agents'), path.join(p.codex, 'agents'), (f) => f.endsWith('.toml'));
  place(path.join(ROOT, 'codex', 'skills'), p.agents, () => true);
  // A file placed before that the plugin no longer has.
  for (const old of manifest.placed || []) if (!placed.includes(old) && fs.existsSync(old)) plan.removes.push({ file: old, why: `Codex: no longer in the plugin: ${old}` });
  plan.placed = placed;
  const example = path.join(ROOT, 'codex', 'config.example.toml');
  if (fs.existsSync(example)) {
    const file = path.join(p.codex, 'config.toml');
    const have = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const { text, changes } = mergeToml(have, tomlKeys(fs.readFileSync(example, 'utf8')));
    if (changes.length) plan.writes.push({ file, text, why: `Codex config: ${changes.join(', ')}`, backup: fs.existsSync(file) });
  }
}

// ---- 3 and 4. pointer, Windows tasks -------------------------------------------------------------------------------

function pointerStep(p, plan) {
  const file = path.join(p.data, 'root');
  const text = slashRoot() + '\n';
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) plan.writes.push({ file, text, why: 'push-lock pointer: the plugin folder', backup: false });
}

function tasksStep(p, plan, manifest, env) {
  if (process.platform !== 'win32' || env.SANAD_SETUP_NO_TASKS === '1') return;
  if (manifest.tasksRoot !== slashRoot()) plan.tasks = true;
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
  const out = { places: p, writes: [], removes: [], notes: [], errors: [], tasks: false, placed: manifest.placed || [] };
  settingsStep(p, out);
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
  return !pl.writes.length && !pl.removes.length && !pl.tasks && !pl.errors.length;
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
  const due = [...pl.writes.map((w) => w.why), ...pl.removes.map((r) => r.why), ...(pl.tasks ? ['Windows: the Docker tasks point at this plugin folder'] : [])];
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
  if (pl.tasks) {
    const ps = path.join(ROOT, 'scripts', 'docker', 'register-tasks.ps1');
    const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps], { encoding: 'utf8', timeout: 60000 });
    if (r.status === 0) { tasksRoot = slashRoot(); log('SETUP: Windows Docker tasks point at this plugin folder'); }
    else log(`SETUP ERROR: register-tasks.ps1 failed (${(r.stderr || r.error?.message || `exit ${r.status}`).trim().split('\n')[0]}); it runs again next time`);
  }
  if (backedUp.length) log(`SETUP: backup of ${backedUp.length} file(s) in ${backups.replace(/\\/g, '/')}`);
  if (pl.writes.some((w) => w.file === path.join(p.claude, 'settings.json'))) log('SETUP: the settings apply from the next session');
  if (!quiet) for (const n of pl.notes) log(`SETUP: ${n}`);
  const before = readManifest(p);
  if (!pl.errors.length && (due.length || before.hash !== sourceHash() || before.tasksRoot !== tasksRoot)) {
    writeFile(path.join(p.data, 'setup.json'), JSON.stringify({ hash: sourceHash(), root: slashRoot(), placed: p.installed ? pl.placed : (readManifest(p).placed || []), tasksRoot, at: new Date().toISOString() }, null, 2) + '\n');
  }
  if (!due.length && !quiet) log('SETUP: nothing to change');
  return pl.errors.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = run(process.argv.slice(2));
