'use strict';
// update-check.cjs — the session start's one line when a newer Sanad version is out.
//
// 2026-12-11 (owner, plugin PR): a developer learns of a new version at session start, with the command that updates it,
// once per version. The version on this machine is <plugin root>/.claude-plugin/plugin.json "version"; the newest is the
// same file on GitHub main, built from its "repository" (https://github.com/<owner>/<repo>). It is read at most once in
// 24 hours, in a child process with a 3 s fetch limit (the hook itself stays synchronous), and kept with what was already
// said in <plugin data>/update.json: { checkedAt, latest, told }. Offline or any error: no line, and no new read until the
// 24 hours pass. Test seam: SANAD_UPDATE_URL replaces the GitHub address; a test run without it reads nothing.
// Fail-open: every error ends in no line.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const DAY_MS = 24 * 60 * 60 * 1000;
const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;
// The child reads the address from its own argument, never from code text, and prints only the "version" value.
const FETCH = "fetch(process.argv[1],{signal:AbortSignal.timeout(3000)})"
  + ".then((r)=>{if(!r.ok)throw new Error('HTTP '+r.status);return r.json();})"
  + ".then((j)=>{process.stdout.write(String(j&&j.version||''));})"
  + ".catch(()=>{process.exitCode=1;})";

// The signs of a test run, as setup.mjs reads them (underTest): a test never reads the real GitHub address, only
// SANAD_UPDATE_URL.
const underTest = (env) => !!(env.NODE_TEST_CONTEXT || env.SANAD_SETUP_HOME || env.SANAD_SETUP_INSTALLED);

const versionParts = (v) => { const m = VERSION.exec(String(v == null ? '' : v)); return m ? m.slice(1).map(Number) : null; };

/** true when a is a newer x.y.z than b, each part compared as a number; false when either is no x.y.z. */
function newer(a, b) {
  const x = versionParts(a), y = versionParts(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** The plugin.json on GitHub main for a https://github.com/<owner>/<repo> repository; '' for any other address. */
function latestUrl(repository) {
  const url = typeof repository === 'string' ? repository : repository && typeof repository.url === 'string' ? repository.url : '';
  const m = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(url.trim());
  if (!m || /^\.+$/.test(m[2])) return '';
  return `https://raw.githubusercontent.com/${m[1]}/${m[2]}/main/.claude-plugin/plugin.json`;
}

/** The newest version the address names, or null on any failure (offline, an HTTP error, no x.y.z, the 5 s limit). */
function fetchLatest(url) {
  try {
    const out = execFileSync(process.execPath, ['-e', FETCH, url], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000, windowsHide: true }).trim();
    return versionParts(out) ? out : null;
  } catch (e) { return null; }
}

function readCache(file) {
  try {
    const c = JSON.parse(fs.readFileSync(file, 'utf8'));
    return c && typeof c === 'object' && !Array.isArray(c) ? c : {};
  } catch (e) { return {}; }
}

// Written whole or not at all: a temp file, then a rename.
function writeCache(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch (e2) { /* nothing more to do */ }
  }
}

// Review 2026-12-11 (Codex, note 10): two sessions that start together both read an empty record and both would tell.
// Only the session that creates <data>/update-told-<version> (exclusive create) tells. A folder that cannot be written
// tells anyway: a line said twice is better than one never said.
function claimTold(dataDir, version) {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.closeSync(fs.openSync(path.join(dataDir, `update-told-${version}`), 'wx'));
    return true;
  } catch (e) { return !(e && e.code === 'EEXIST'); }
}

/** The update line for this session, or ''. `root` is the plugin folder, `dataDir` its data folder. */
function updateNotice({ root, dataDir, env = process.env, now = Date.now() }) {
  if (!root || !dataDir) return '';
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(path.join(root, '.claude-plugin', 'plugin.json'), 'utf8').replace(/^﻿/, '')); } catch (e) { return ''; }
  const current = String((manifest && manifest.version) || '');
  if (!versionParts(current)) return '';
  const url = env.SANAD_UPDATE_URL || (underTest(env) ? '' : latestUrl(manifest.repository));
  if (!/^https?:\/\//i.test(url)) return '';
  const file = path.join(dataDir, 'update.json');
  const cache = readCache(file);
  const at = Date.parse(cache.checkedAt);
  const due = !(at <= now && now - at < DAY_MS);
  const next = { ...cache };
  if (due) { next.checkedAt = new Date(now).toISOString(); next.latest = fetchLatest(url); }
  const latest = versionParts(next.latest) ? next.latest : null;
  const fresh = !!latest && newer(latest, current) && next.told !== latest;
  // The version is x.y.z (checked above), so the marker name is a plain file name.
  const tell = fresh && claimTold(dataDir, latest);
  if (fresh) next.told = latest;
  if (due || fresh) writeCache(file, next);
  return tell
    ? `Sanad ${latest} is out (this machine has ${current}). Update: claude plugin marketplace update sanad, then claude plugin update sanad@sanad, then restart Claude Code.`
    : '';
}

module.exports = { updateNotice, newer, latestUrl, DAY_MS };
