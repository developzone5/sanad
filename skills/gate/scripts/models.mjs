#!/usr/bin/env node
// models.mjs — which model each Sanad role runs on, in the models this account really has.
//
// 2026-12-12 (owner, PR 3 items 1 and 2): every Claude role names a family alias (opus, sonnet), and a launch on a family
// the account does not have was refused, and the review stopped. Now the account's models are known, and a role whose
// family is missing runs on the next family of its fallback order. Haiku is never used.
// 2026-12-22 (owner, 1.6.5): "No Fable anywhere. Boss and judge run on opus. The second reviewer, used only when Codex is
// missing, runs on Sonnet, because it must never be the model that writes the code." The family left every list; a saved
// record that still names it (models.json, writer.json) is read as if that name were not there.
//   - The account's models, in this order: the test seams (SANAD_ACCOUNT_MODELS for Claude families,
//     SANAD_ACCOUNT_CODEX_MODELS for Codex model ids; comma lists, tests only) → <state>/models.json
//     ({ claude: { have: [...] }, codex: { have: [...] }, at }), written by `models.mjs probe` (one tiny
//     `claude -p --model <alias>` per family) or by `models.mjs drop <engine> <model>` after a launch was refused for its
//     model → not known (null): every role keeps its pinned family, as before.
//   - Fallback, no Haiku: opus → sonnet; sonnet → opus.
//   - Codex: a role's model id not in the account's list gives no `-m` (Codex's own default model), with one line.
//   - The second reviewer (D2, a Claude task on a machine without Codex) runs on Sonnet, never on Opus (the writer of the
//     code) and never on the family that wrote this task's code. No Sonnet, or Sonnet is the writer: a blocker.
// 2026-12-12 (owner): "Codex roles must use the newest model the account has, not a pinned one." A Codex role runs on the
// newest model of its tier (astra: boss, expert, risk reviewer; sol: reviewer, practical expert, worker) in the account's
// Codex list (`codex debug models`, read once per day and kept in <state>/codex-models.json), at xhigh. The list cannot be
// read: the pinned model of the role file; no pinned model: Codex's default. codexPick gives the one line that says which.
// Claude roles name a family alias (opus, sonnet), which is always the newest model of that family.
// <state> is SANAD_STATE_DIR (made absolute), else ~/.claude/state. No git setting is read or written.
//
// Usage: node models.mjs role <role> [--engine claude|codex] [--notes <dir>]   prints the model (alias or Codex id);
//                                                                               exit 3 when none
//        node models.mjs probe                                  asks claude once per family and saves the list
//        node models.mjs drop <claude|codex> <model>            takes one model out of the saved list
//        node models.mjs writer <notes dir> [--model <family>]  the family that writes this task's code, kept for the task
//                                                               (--model: the session's own family, confirmed)
//        node models.mjs list                                   prints what is known
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isMain } from './is-main.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `models.mjs — which model each Sanad role runs on, in the models this account really has.
Usage: node models.mjs role <role> [--engine claude|codex] [--notes <dir>]   prints the model (alias or Codex id); exit 3 when none
       node models.mjs probe                                  asks claude once per family and saves the list
       node models.mjs drop <claude|codex> <model>            takes one model out of the saved list
       node models.mjs writer <notes dir> [--model <family>]  the family that writes this task's code, kept for the task
       node models.mjs list                                   prints what is known
Example: node {script} role boss --engine claude --notes /work/notes/shop-142`);

export const FAMILIES = ['opus', 'sonnet'];
export const FALLBACK = {
  opus: ['opus', 'sonnet'],
  sonnet: ['sonnet', 'opus'],
};
// The roles of engines.md's table, the second reviewer, and the remote roles of orca-launch.sh. `claude`: the pinned
// family; `agent`: the Claude agent type; `codex`: the Codex role file (~/.codex/agents/<name>.toml), null where a Codex
// session uses its own default.
export const ROLES = {
  main: { claude: 'opus', agent: '', codex: null },
  boss: { claude: 'opus',agent: 'sanad:routing-boss', codex: 'sanad-boss' },
  risk: { claude: 'opus', agent: 'sanad:independent-reviewer', codex: 'sanad-risk-reviewer' },
  whole: { claude: 'sonnet', agent: 'sanad:routine-reviewer', codex: 'sanad-reviewer' },
  recheck: { claude: 'sonnet', agent: 'sanad:recheck-reviewer', codex: 'sanad-reviewer' },
  secondLook: { claude: 'opus', agent: 'sanad:second-look', codex: 'sanad-expert' },
  noteCheck: { claude: 'opus', agent: 'sanad:note-checker', codex: 'sanad-expert' },
  expert: { claude: 'opus', agent: 'sanad:braintrust-expert', codex: 'sanad-expert' },
  practical: { claude: 'sonnet', agent: 'sanad:braintrust-expert-sonnet', codex: 'sanad-practical-expert' },
  worker: { claude: 'sonnet', agent: 'sanad:sonnet-worker', codex: 'sanad-worker' },
  second: { claude: 'sonnet', agent: 'sanad:second-reviewer', codex: null },
  // orca-launch.sh --role (its own names; recheck above is the same role)
  code: { claude: 'opus', agent: '', codex: null },
  'risk-review': { claude: 'opus', agent: '', codex: null },
  review: { claude: 'sonnet', agent: '', codex: null },
  chore: { claude: 'sonnet', agent: '', codex: null },
  tests: { claude: 'sonnet', agent: '', codex: null },
  judge: { claude: 'opus', agent: '', codex: null },
};
export const ENGINES = ['claude', 'codex'];
const SEAM = { claude: 'SANAD_ACCOUNT_MODELS', codex: 'SANAD_ACCOUNT_CODEX_MODELS' };

const stateDir = ({ env = process.env, stateDir: dir } = {}) => path.resolve(dir || env.SANAD_STATE_DIR || path.join(os.homedir(), '.claude', 'state'));
export const modelsFile = (opts = {}) => path.join(stateDir(opts), 'models.json');
const list = (text) => String(text).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

function readSaved(opts = {}) {
  try {
    const got = JSON.parse(fs.readFileSync(modelsFile(opts), 'utf8').replace(/^﻿/, ''));
    return got && typeof got === 'object' && !Array.isArray(got) ? got : {};
  } catch { return {}; }
}
// The models a launch was refused for, kept beside an unknown list (a Codex list is never probed).
function goneOf(saved, engine) {
  const e = saved[engine];
  return new Set(e && Array.isArray(e.gone) ? e.gone.map((m) => String(m).toLowerCase()) : []);
}

/** The account's models of one engine: a Set of lower-case names, or null when not known. */
export function accountModels(engine, { env = process.env, stateDir: dir } = {}) {
  if (!ENGINES.includes(engine)) throw new Error('engine must be one of ' + ENGINES.join(', '));
  const seam = env[SEAM[engine]];
  if (seam !== undefined && String(seam).trim() !== '') return new Set(list(seam));
  const saved = readSaved({ env, stateDir: dir });
  const e = saved[engine];
  if (!e || !Array.isArray(e.have)) return null;
  const have = engine === 'claude' ? claudeFamilies(e.have) : e.have.map((m) => String(m).toLowerCase());
  if (!have) return null;
  const gone = goneOf(saved, engine);
  return new Set(have.filter((m) => !gone.has(m)));
}
// 2026-12-22 (owner, 1.6.5): the families of a saved Claude list that a role can run on. An old list may hold a name that
// is no family any more; a list with only such names says nothing about today's families: not known (null).
function claudeFamilies(have) {
  const known = have.map((m) => String(m).toLowerCase()).filter((m) => FAMILIES.includes(m));
  return have.length && !known.length ? null : known;
}
// The models known to be gone while the list itself is not known (a drop with no list saved).
function knownGone(engine, opts) {
  const seam = (opts.env || process.env)[SEAM[engine]];
  return seam !== undefined && String(seam).trim() !== '' ? new Set() : goneOf(readSaved(opts), engine);
}
// 2026-12-13 (Codex re-check r2, PR 111 F4): a Codex model refused yesterday stayed refused after today's fresh account
// list named it again, so the daily pick could never come back to it. A Codex drop now keeps its time (gone + goneAt);
// with a list that was read, only the models refused after that list was read are left out. A drop with no time (made
// before this rule) is older than any list read now: the list decides again.
function goneSince(opts, listAt) {
  const seam = (opts.env || process.env)[SEAM.codex];
  if (seam !== undefined && String(seam).trim() !== '') return new Set();
  const saved = readSaved(opts);
  const at = saved.codex && saved.codex.goneAt && typeof saved.codex.goneAt === 'object' ? saved.codex.goneAt : {};
  return new Set([...goneOf(saved, 'codex')].filter((m) => Date.parse(at[m]) >= listAt));
}

/** The family a role of `family` runs on: { model, fallback, why }. model null: no family of its order is in the account. */
export function pickFamily(family, opts = {}) {
  if (!FALLBACK[family]) throw new Error('family must be one of ' + FAMILIES.join(', '));
  const have = accountModels('claude', opts);
  const gone = knownGone('claude', opts);
  const order = FALLBACK[family].filter((f) => !gone.has(f));
  if (!have) {
    const model = order[0] || null;
    return { model, fallback: model !== family, why: model === family ? 'the account\'s models are not known: the pinned family' : model ? `${family} was refused before: ${model}` : `none of ${FALLBACK[family].join(', ')} can be used` };
  }
  const model = order.find((f) => have.has(f)) || null;
  if (!model) return { model: null, fallback: true, why: `none of ${FALLBACK[family].join(', ')} is in the account` };
  return { model, fallback: model !== family, why: model === family ? `${family} is in the account` : `${family} is not in the account: ${model}` };
}

/** The model id of a Codex role file (<codex home>/agents/<role>.toml, its top-level `model = "..."`), or ''. */
export function codexRoleId(role, { codexHome, env = process.env } = {}) {
  try {
    const home = codexHome || env.SANAD_CODEX_HOME || path.join(os.homedir(), '.codex');
    const text = fs.readFileSync(path.join(home, 'agents', `${role}.toml`), 'utf8').replace(/^﻿/, '');
    // Only the role's own top-level setting counts: a `model = "..."` line inside the multi-line instructions
    // (a text example) or under a [table] is not the role's model (the independent check, 2026-11-19).
    const top = text.replace(/("""|''')[\s\S]*?\1/g, '""').split(/^[ \t]*\[/m)[0];
    const m = /^[ \t]*model[ \t]*=[ \t]*(?:"([^"\r\n]*)"|'([^'\r\n]*)')/m.exec(top);
    return m ? (m[1] ?? m[2]).trim() : '';
  } catch { return ''; }
}

// ---- The account's Codex model list (2026-12-12, owner: the newest model of the role's tier) ----
// The tier each Codex role names today (the owner's words); a role not listed takes the tier of its pinned model id.
export const CODEX_TIERS = { 'sanad-boss': 'astra', 'sanad-expert': 'astra', 'sanad-risk-reviewer': 'astra', 'sanad-reviewer': 'sol', 'sanad-practical-expert': 'sol', 'sanad-worker': 'sol' };
const VERSION_ID = /^gpt-(\d+(?:\.\d+)*)-([a-z][a-z0-9]*)$/i;
export const codexTier = (role, pinned = '') => CODEX_TIERS[role] || ((VERSION_ID.exec(String(pinned)) || [])[2] || '').toLowerCase();
const versionOf = (slug, tier) => {
  const m = VERSION_ID.exec(String(slug));
  return m && m[2].toLowerCase() === tier ? m[1].split('.').map(Number) : null;
};
// 6.3 > 6.2 > 6.1 > 6 > 5.6; 6.10 > 6.9 (each part a number; a missing part is 0).
const newer = (a, b) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  return false;
};
/** The models of a Codex list text ({"models":[{slug, visibility, supported_reasoning_levels}]}): [{ slug, visibility,
 *  xhigh }], or null when it is not that shape. */
export function parseCodexList(text) {
  try {
    const got = JSON.parse(String(text).replace(/^﻿/, ''));
    if (!got || !Array.isArray(got.models)) return null;
    return got.models.filter((m) => m && typeof m.slug === 'string').map((m) => ({
      slug: m.slug, visibility: String(m.visibility || ''),
      xhigh: (Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels : []).some((l) => (l && typeof l === 'object' ? l.effort : l) === 'xhigh'),
    }));
  } catch { return null; }
}
/** The newest listed model of `tier` that supports xhigh, never one in `skip`; '' when there is none. */
export function newestOfTier(list, tier, skip = new Set(), have = null) {
  let best = '', bestV = null;
  for (const m of list || []) {
    const v = versionOf(m.slug, tier);
    const id = m.slug.toLowerCase();
    if (!v || m.visibility !== 'list' || !m.xhigh || skip.has(id) || (have && !have.has(id))) continue;
    if (!bestV || newer(v, bestV)) { best = m.slug; bestV = v; }
  }
  return best;
}
const today = () => new Date().toISOString().slice(0, 10);
export const codexListFile = (opts = {}) => path.join(stateDir(opts), 'codex-models.json');
const failedToday = new Map();
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// 2026-12-12 (Codex re-check, PR 111 N6): a saved list of `[null]` crashed the pick (m.slug of null). Each saved entry is
// { slug, visibility, xhigh } with a non-empty string slug, a string visibility and a boolean xhigh (parseCodexList's
// shape); one entry of another shape makes today's copy unreadable, and the role keeps its pinned model.
const savedEntry = (m) => !!m && typeof m === 'object' && typeof m.slug === 'string' && m.slug !== '' && typeof m.visibility === 'string' && typeof m.xhigh === 'boolean';
// 2026-12-13 (Codex re-check r2, PR 111, the note on models.mjs): a model refused once stayed refused whenever a later
// daily read failed, even after a good list read after the refusal named it again (access came back): the role lost its
// pinned model to Codex's default. A failed attempt now keeps the last good list of the same source (`last`: { at, models:
// [slug] }), and a refusal older than that list, which names the model, no longer counts while the list cannot be read.
// 2026-12-13 (Codex re-check r3, PR 111 F6): `last` kept only the slugs, so a refused model that list showed hidden or
// without xhigh was brought back too ("pinned: list unreadable"). It keeps the whole entries now ({ slug, visibility,
// xhigh }), and a refusal is cleared only for a model the list shows listed with xhigh (lastEligible). A `last` of the
// earlier slug-only shape is not read.
function lastGood(saved, source) {
  if (!saved || typeof saved !== 'object' || saved.source !== source) return null;
  const at = Number.isFinite(Date.parse(saved.at)) ? saved.at : '';
  if (at && Array.isArray(saved.models) && saved.models.every(savedEntry)) return { at, models: saved.models.map((m) => ({ slug: m.slug, visibility: m.visibility, xhigh: m.xhigh })) };
  const l = saved.last;
  return l && typeof l === 'object' && Number.isFinite(Date.parse(l.at)) && Array.isArray(l.models) && l.models.every(savedEntry) ? { at: l.at, models: l.models } : null;
}
/** The models a last good list shows as usable (listed, with xhigh), lowercase. */
const lastEligible = (last) => new Set((last.models || []).filter((m) => savedEntry(m) && m.visibility === 'list' && m.xhigh).map((m) => m.slug.toLowerCase()));
// 2026-12-12 (Codex re-check, PR 111 N5): today's attempt of `source`, shared by every process through <state>: { models }
// (a good list), { failed } (codex was asked today and gave no list), or null (no attempt of that source today).
function attemptToday(file, source) {
  let saved;
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { return null; }
  if (!saved || typeof saved !== 'object' || saved.date !== today() || saved.source !== source) return null;
  if (saved.failed) return { failed: String(saved.why || 'codex debug models gave no list'), last: lastGood(saved, source) };
  // F4 (2026-12-13): when the list was read (`at`; a copy without it: the start of its day), for the refusals after it.
  const at = Number.isFinite(Date.parse(saved.at)) ? Date.parse(saved.at) : Date.parse(`${saved.date}T00:00:00.000Z`);
  if (Array.isArray(saved.models) && saved.models.every(savedEntry)) return { models: saved.models, at };
  return { failed: 'today\'s saved Codex list is not valid' };
}
// The lock of one daily attempt: another process asks codex now. It is old (its owner is gone, or it is older than any
// attempt runs) when its process id is not alive or it is older than LOCK_OLD_MS.
const LOCK_OLD_MS = 60000;
const LOCK_WAIT_MS = 35000;
function takeLock(lock) {
  try { fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx' }); return true; } catch (e) { return e.code === 'EEXIST' ? false : null; }
}
function lockIsOld(lock) {
  try {
    const st = fs.statSync(lock);
    if (Date.now() - st.mtimeMs > LOCK_OLD_MS) return true;
    const pid = Number(JSON.parse(fs.readFileSync(lock, 'utf8')).pid);
    if (!(pid > 0)) return false;
    try { process.kill(pid, 0); return false; } catch (e) { return e.code === 'ESRCH'; }
  } catch { return !fs.existsSync(lock); }
}
/** The account's Codex list: { models, from } or { models: null, why }. Sources, in order: SANAD_CODEX_MODELS_FILE (a
 *  JSON file, the test seam) → `codex debug models` (SANAD_CODEX_BIN, else codex on PATH), asked at most once per day:
 *  the attempt and its answer (the list, or that it failed) are kept in <state>/codex-models.json with its date and
 *  source, and every later call that day, in any process, reads that copy. A Codex home given by the caller or
 *  SANAD_CODEX_HOME (tests) is not the real one, so codex is not run for it unless SANAD_CODEX_BIN names one.
 *  2026-12-12 (Codex re-check, PR 111 N4): Codex's own cache (<codex home>/models_cache.json) is no source any more: a
 *  failed account command with an old cache picked an old model (Astra 6.0 over the pinned 6.2). A list that cannot be
 *  read is the owner's fallback: the pinned model. */
export function codexList(opts = {}) {
  const env = opts.env || process.env;
  if (env.SANAD_CODEX_MODELS_FILE) {
    const file = path.resolve(env.SANAD_CODEX_MODELS_FILE);
    let text = null;
    try { text = fs.readFileSync(file, 'utf8'); } catch { /* unreadable */ }
    const models = text === null ? null : parseCodexList(text);
    // F4 (2026-12-13): the list is as new as its file.
    let at = Date.now();
    try { at = fs.statSync(file).mtimeMs; } catch { /* read just now */ }
    return models ? { models, from: file, at } : { models: null, why: `${file} cannot be read` };
  }
  const ownHome = !opts.codexHome && !env.SANAD_CODEX_HOME;
  const unreadable = (why, last = null) => ({ models: null, why: `the account's Codex list cannot be read${why ? ` (${why})` : ''}`, ...(last ? { last } : {}) });
  if (!env.SANAD_CODEX_BIN && !ownHome) return unreadable('');
  const bin = env.SANAD_CODEX_BIN || 'codex';
  const source = `codex debug models (${bin})`;
  const cacheFile = codexListFile({ env });
  const answer = (got) => (got.models ? { models: got.models, from: `${source}, read ${today()}`, at: got.at } : unreadable(got.failed, got.last));
  let got = attemptToday(cacheFile, source);
  if (got) return answer(got);
  const key = `${cacheFile}|${source}|${today()}`;
  if (failedToday.has(key)) return unreadable(failedToday.get(key).why, failedToday.get(key).last);
  // One process asks codex; another one that comes meanwhile waits for its answer, never asks again (N5). A state folder
  // that cannot hold the lock (null) asks without it.
  const lock = `${cacheFile}.lock`;
  try { fs.mkdirSync(path.dirname(cacheFile), { recursive: true }); } catch { /* takeLock says so */ }
  let mine = takeLock(lock);
  for (const end = Date.now() + LOCK_WAIT_MS; mine === false && Date.now() < end;) {
    pause(100);
    got = attemptToday(cacheFile, source);
    if (got) return answer(got);
    if (lockIsOld(lock)) { try { fs.unlinkSync(lock); } catch { /* another process took it away */ } mine = takeLock(lock); }
  }
  if (mine === false) return unreadable('another process is still asking codex for it');
  try {
    got = attemptToday(cacheFile, source);
    if (got) return answer(got);
    // The last good list of this source (an earlier day's copy, or the one an earlier failure kept), for a failure now.
    let last = null;
    try { last = lastGood(JSON.parse(fs.readFileSync(cacheFile, 'utf8').replace(/^﻿/, '')), source); } catch { last = null; }
    const r = runTool(bin, ['debug', 'models'], { env, timeout: 30000 });
    const models = r.status === 0 ? parseCodexList(r.stdout) : null;
    const why = models ? '' : r.error ? `codex did not run: ${r.error.code || r.error.message}` : `codex debug models ended with ${r.status === 0 ? 'no list' : `status ${r.status ?? r.signal}`}`;
    const readAt = Date.now();
    try { writeJson(cacheFile, models ? { date: today(), source, at: new Date(readAt).toISOString(), models } : { date: today(), source, failed: true, why, ...(last ? { last } : {}) }); } catch { /* the copy is a saving only */ }
    if (models) return { models, from: source, at: readAt };
    failedToday.set(key, { why, last });
    return unreadable(why, last);
  } finally { if (mine) try { fs.unlinkSync(lock); } catch { /* gone */ } }
}

/** The model of a Codex role file name (sanad-*), with its one plain line: { model ('' = Codex's default), fallback, why,
 *  line }. The newest model of the role's tier in the account's list; a list that was read with none of the tier
 *  (listed, with xhigh): Codex's default; the list cannot be read: the pinned model of the role file; none pinned:
 *  Codex's default. Every launch of a Codex role reads it here. */
export function codexPick(codexRole, opts = {}) {
  const id = codexRoleId(codexRole, opts);
  const tier = codexTier(codexRole, id);
  const have = accountModels('codex', opts);
  const gone = knownGone('codex', opts);
  const list = tier ? codexList(opts) : { models: null };
  if (list.models) {
    // F4 (2026-12-13): a fresh list reconsiders the refusals made before it was read.
    const newest = newestOfTier(list.models, tier, goneSince(opts, Number.isFinite(list.at) ? list.at : Date.now()), have);
    if (newest) return { model: newest, fallback: false, why: `${codexRole}: ${newest}`, line: `CODEX MODEL: ${codexRole} -> ${newest} (newest ${tier} in the account list, xhigh)` };
    // 2026-12-12 (Codex re-check, PR 111 N3): a list that was read and holds no listed model of the tier with xhigh confirms
    // that none can be used: Codex's default, never the pinned model (missing there, hidden, or without xhigh).
    return { model: '', fallback: true, why: `no listed ${tier} model with xhigh is in this account's Codex list`, line: `CODEX MODEL: ${codexRole} -> default (Codex default: no listed ${tier} model with xhigh in the account list)` };
  }
  const reason = 'list unreadable';
  // The note on models.mjs (2026-12-13): a refusal older than the last good list that named the model no longer counts.
  if (list.last && Array.isArray(list.last.models)) {
    const since = goneSince(opts, Date.parse(list.last.at));
    const named = lastEligible(list.last);   // F6 (2026-12-13): listed and with xhigh, not only named
    for (const m of [...gone]) if (named.has(m) && !since.has(m)) gone.delete(m);
  }
  if (!id) return { model: '', fallback: false, why: `no model setting found for ${codexRole}`, line: `CODEX MODEL: ${codexRole} -> default (Codex default: no pinned model)` };
  if ((have && !have.has(id.toLowerCase())) || gone.has(id.toLowerCase())) return { model: '', fallback: true, why: `${id}, the model of ${codexRole}, is not in this account's Codex models`, line: `CODEX MODEL: ${codexRole} -> default (Codex default: the pinned ${id} is not in the account)` };
  return { model: id, fallback: false, why: `${codexRole}: ${id}`, line: `CODEX MODEL: ${codexRole} -> ${id} (pinned: ${reason})` };
}
// 2026-12-13 (Codex re-check r2, PR 111 F3): in a Codex task the second look and the note check printed a Claude launch
// (`Agent sanad:second-look`, `Agent sanad:note-checker`), so they never ran on the Codex model picked for their role. The
// task's engine is read from its notes folder as sanad.mjs reads it (task.json's engine, else engine.txt, else claude);
// a Codex task gets a Codex launch: a fresh agent with the role file's instructions, the model codexPick chose (none:
// Codex's default) and xhigh, followed by its one CODEX MODEL line.
export function taskEngine(notes) {
  if (!notes) return 'claude';
  const dir = path.resolve(String(notes));
  let engine = '';
  try { engine = String(JSON.parse(fs.readFileSync(path.join(dir, 'task.json'), 'utf8').replace(/^﻿/, '')).engine || ''); } catch { /* none */ }
  if (!engine) { try { engine = fs.readFileSync(path.join(dir, 'engine.txt'), 'utf8').trim().split(/\s+/)[0]; } catch { /* none */ } }
  engine = engine.trim().toLowerCase();
  return ENGINES.includes(engine) ? engine : 'claude';
}
/** A read-only Codex seat's launch: `LAUNCH: Codex fresh agent, role <role>[, model <id>], reasoning_effort xhigh ·
 *  prompt: <start> Your Codex role is <role>: ... <rest>`, then its one CODEX MODEL line. */
export function codexLaunch(codexRole, start, rest, opts = {}) {
  const got = codexPick(codexRole, opts);
  return `LAUNCH: Codex fresh agent, role ${codexRole}${got.model ? `, model ${got.model}` : ''}, reasoning_effort xhigh, no earlier turns · prompt: ${start} ` +
    `Your Codex role is ${codexRole}: read ~/.codex/agents/${codexRole}.toml first and follow it. ${rest}\n${got.line}`;
}
/** The model of a Codex role file name (sanad-*): { model ('' = Codex's default), fallback, why }. */
export function codexModelFor(codexRole, opts = {}) {
  const { model, fallback, why } = codexPick(codexRole, opts);
  return { model, fallback, why };
}

/** The model of a Sanad role: { model, fallback, why }. Codex: '' means no -m (Codex's own default model). */
export function roleModel(role, { engine = 'claude', ...opts } = {}) {
  const r = ROLES[role];
  if (!r) throw new Error(`unknown role '${role}' (${Object.keys(ROLES).join(', ')})`);
  if (!ENGINES.includes(engine)) throw new Error('engine must be one of ' + ENGINES.join(', '));
  if (engine === 'codex') return r.codex ? codexModelFor(r.codex, opts) : { model: '', fallback: false, why: `${role}: a Codex session runs on its own default model` };
  // Review note 3: the second reviewer's model is secondReviewer's answer, never the plain fallback order (which can
  // reach Opus, or the writer's own family).
  if (role === 'second') {
    const s = secondReviewer(opts);
    return s.blocker ? { model: null, fallback: true, why: s.blocker } : { model: s.model, fallback: s.model !== r.claude, why: s.why };
  }
  return pickFamily(r.claude, opts);
}

/** The second reviewer (D2): { agent, model, why } on Sonnet; { blocker } when Sonnet is not in the account or writes this
 *  task's code. It never runs on Opus, nor on the family the code writer runs on (review note 2; 1.6.5, the owner). */
export function secondReviewer(opts = {}) {
  const have = accountModels('claude', opts);
  const gone = knownGone('claude', opts);
  // 2026-12-12 (Codex review PR 111 F2): the writer is the one this task saved (opts.notes, taskWriter), not today's list:
  // a probe that finds Opus after Fable wrote the code must not make Fable the reviewer.
  // 2026-12-12 (Codex re-check, PR 111 N1): the start saves only an estimate (an unknown account estimates Opus); when a
  // probe then finds no Opus, Fable writes the code and became its own second reviewer. Now the task keeps every writer:
  // a confirmed one (models.mjs writer <notes> --model <family>, when implementation starts) replaces the estimate; while
  // the writer is only an estimate, the family the main role runs on with today's list is a writer too. The second
  // reviewer never runs on any of them.
  const writers = opts.writer ? [opts.writer] : opts.notes ? taskWriters(opts.notes, opts) : [pickFamily(ROLES.main.claude, opts).model];
  if (gone.has('sonnet') || (have && !have.has('sonnet'))) return { blocker: 'SECOND REVIEWER BLOCKED: Sonnet is not in this account, and the second reviewer never runs on Opus (the model that writes the code). Install Codex, or run on an account with Sonnet; then write the plan again.' };
  if (writers.includes('sonnet')) return { blocker: 'SECOND REVIEWER BLOCKED: Sonnet writes the code of this task, and the second reviewer never runs on the code writer\'s model or on Opus. Install Codex; then write the plan again.' };
  return { agent: ROLES.second.agent, model: 'sonnet', why: have ? 'Sonnet is in the account' : 'the account\'s models are not known: Sonnet, the pinned family' };
}

// 2026-12-12 (Codex review PR 111 F2): the family that writes a task's code, saved once in the task's notes folder
// (writer.json) and kept for the whole task. `opts.model` names it (the session knows its own model); else the main
// role's family on the account's list of now. The first save wins: a second process reads the saved one.
export const writerFile = (notes) => path.join(path.resolve(String(notes)), 'writer.json');
// 2026-12-12 (Codex re-check, PR 111 N1): writer.json is { model, at, confirmed, writers }. A save with no family named is
// an estimate (confirmed false: the main role's family on today's list); `opts.model` is the family the session itself
// runs on, confirmed when implementation starts. A confirmed writer replaces an estimate; a second confirmed family is
// added to `writers` (both wrote code). A file from before (no `confirmed`) counts as an estimate.
// 2026-12-22 (owner, 1.6.5): an old file may name a family that is gone; the other writers it names still count, and a file
// with no family of today reads as none.
// 2026-12-22 (review of 1.6.5: a confirmed writer of a family that is gone, on an account with Sonnet only, blocked the
// second reviewer, though Sonnet never wrote): a confirmed record whose every name is a family keeps the ones that are gone
// in `gone`: the writer is known, so none is guessed in its place (model null). Any other name leaves the writer unknown.
// 2026-12-22 (third read of 1.6.5): any small word was read as such a family, "unknown" too, and Sonnet could then review
// its own work. Only a family this file really had counts, and git history has one that is gone. The name is here only to
// read an old record: it is in no list a model is picked from (r165-model-families.test.mjs checks both).
const PAST_FAMILIES = ['fable'];
function readWriter(file) {
  try {
    const got = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
    if (!got) return null;
    const named = [...new Set([...(Array.isArray(got.writers) ? got.writers : []), got.model])];
    const writers = named.filter((f) => FAMILIES.includes(f));
    const past = named.filter((f) => PAST_FAMILIES.includes(f));
    const gone = got.confirmed === true && writers.length + past.length === named.length ? past : [];
    if (!writers.length && !gone.length) return null;
    return { model: FAMILIES.includes(got.model) ? got.model : writers.at(-1) || null, confirmed: got.confirmed === true, writers, gone };
  } catch { return null; }
}
export function taskWriter(notes, opts = {}) {
  const file = writerFile(notes);
  const saved = readWriter(file);
  const asked = String(opts.model || '').trim().toLowerCase();
  if (asked && !FAMILIES.includes(asked)) throw new Error(`a Claude model is a family: ${FAMILIES.join(', ')}`);
  if (saved && (!asked || (saved.confirmed && saved.writers.includes(asked)))) return asked || saved.model || pickFamily(ROLES.main.claude, opts).model;
  if (asked) {
    // The confirmed writer: it replaces an estimate, and joins an earlier confirmed writer.
    const writers = saved && saved.confirmed ? [...saved.gone, ...saved.writers, asked] : [asked];
    writeJson(file, { model: asked, at: new Date().toISOString(), confirmed: true, writers });
    return asked;
  }
  const model = pickFamily(ROLES.main.claude, opts).model;
  if (!model) return null;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ model, at: new Date().toISOString(), confirmed: false, writers: [model] }) + '\n', { flag: 'wx' });
  } catch (e) { if (e.code === 'EEXIST') return (readWriter(file) || { model }).model; throw e; }
  return model;
}
/** Every family that writes (or, while only an estimate is saved, may write) this task's code: the confirmed writers;
 *  else the saved estimate and the main role's family on today's list. Saves the estimate when none is saved. */
export function taskWriters(notes, opts = {}) {
  const file = writerFile(notes);
  let saved = readWriter(file);
  if (!saved) { try { taskWriter(notes, { ...opts, model: undefined }); } catch { /* not saved: today's family below */ } saved = readWriter(file); }
  const now = pickFamily(ROLES.main.claude, opts).model;
  if (!saved) return [now];
  return saved.confirmed ? [...saved.gone, ...saved.writers] : [...new Set([...saved.writers, now].filter(Boolean))];
}

/** An executable named `name` on PATH (with PATHEXT on Windows). The file is found, never run (welcome.js onPath). */
function onPath(name, env) {
  const win = process.platform === 'win32';
  const exts = win ? String(env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  for (const raw of String(env[key] || '').split(path.delimiter)) {
    const dir = raw.trim().replace(/^"(.*)"$/, '$1');
    if (!dir) continue;
    for (const ext of exts) {
      const file = path.join(dir, name + ext);
      try {
        if (!fs.statSync(file).isFile()) continue;
        if (!win) fs.accessSync(file, fs.constants.X_OK);
        return file;
      } catch { /* not here */ }
    }
  }
  return null;
}

/** D1: Codex is on this machine when `codex` is on PATH and the Codex home exists (welcome.js's rule). */
export function codexHere(env = process.env) {
  if (!onPath('codex', env)) return false;
  const home = env.SANAD_CODEX_HOME || path.join(os.homedir(), '.codex');
  try { return fs.statSync(home).isDirectory(); } catch { return false; }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(tmp, file);
  return file;
}
const writeSaved = (saved, opts) => writeJson(modelsFile(opts), saved);

// 2026-12-12 (Codex review PR 111 F18): a Windows .cmd or .bat shim runs through cmd.exe, which split an unquoted path
// such as C:\Program Files\Claude\claude.cmd at its first space. The whole line is now quoted for cmd (/s /c "..."), each
// word in its own quotes, so the path and every argument stay whole. An .exe, or any program off Windows, runs directly.
const cmdWord = (w) => (/^[A-Za-z0-9_\-.:\\/=]+$/.test(w) ? w : `"${String(w).replace(/"/g, '""')}"`);
export function runTool(bin, args, { env = process.env, timeout = 120000 } = {}) {
  const base = { env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout };
  if (process.platform !== 'win32') return spawnSync(bin, args, base);
  const file = /[\\/]/.test(bin) ? bin : onPath(bin, env) || bin;
  if (!/\.(cmd|bat)$/i.test(file)) return spawnSync(file, args, base);
  const line = [file, ...args].map(cmdWord).join(' ');
  return spawnSync(env.ComSpec || process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], { ...base, windowsVerbatimArguments: true });
}

/** Takes `model` out of the saved list of `engine` (a launch was refused for it). Returns the saved file. */
export function dropModel(engine, model, opts = {}) {
  if (!ENGINES.includes(engine)) throw new Error('engine must be one of ' + ENGINES.join(', '));
  const name = String(model || '').trim().toLowerCase();
  if (!name) throw new Error('drop needs a model name');
  if (engine === 'claude' && !FAMILIES.includes(name)) throw new Error(`a Claude model is a family: ${FAMILIES.join(', ')}`);
  const saved = readSaved(opts);
  const e = saved[engine] && typeof saved[engine] === 'object' ? { ...saved[engine] } : {};
  if (engine === 'claude') e.have = (Array.isArray(e.have) && claudeFamilies(e.have) || FAMILIES).filter((f) => f !== name);
  else if (Array.isArray(e.have)) e.have = e.have.filter((m) => String(m).toLowerCase() !== name);
  else {
    e.gone = [...new Set([...(Array.isArray(e.gone) ? e.gone : []), name])];
    // F4 (2026-12-13): when it was refused, so a Codex list read later reconsiders it.
    e.goneAt = { ...(e.goneAt && typeof e.goneAt === 'object' ? e.goneAt : {}), [name]: new Date().toISOString() };
  }
  saved[engine] = e;
  return writeSaved(saved, opts);
}

/** Asks claude once per family (`claude -p --model <alias>`) and saves the families that answered. The binary seam is
 * SANAD_CLAUDE_BIN. When no family answers (claude missing, not signed in, offline) nothing is saved. */
// 2026-12-12 (Codex review PR 111 F19): a family whose call timed out, was killed, did not start, or failed with a passing
// error (overloaded, rate limit, network, a server error) is not known to be missing. One such family and nothing is
// saved: the list before stays (or none: every role keeps its pinned family), and the next start probes again. Only an
// answer, or a refusal, counts.
// 2026-12-12 (Codex re-check, PR 111 F19): `Connection error.` and `DNS lookup failed.` were read as refusals, so a network
// failure took a family out of the list. A failed connection, a DNS failure and an unreachable host are passing too.
const PASSING = /overloaded|rate.?limit|too many requests|timed? ?out|timeout|network|ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|socket hang up|fetch failed|connection (?:error|refused|reset|closed|lost|failed)|(?:unable|failed) to connect|could not connect|\bDNS\b|getaddrinfo|unreachable|offline|\b(?:429|500|502|503|504|529)\b|temporarily|try again/i;
export function probe(opts = {}) {
  const env = opts.env || process.env;
  const bin = env.SANAD_CLAUDE_BIN || 'claude';
  const timeout = Number(env.SANAD_PROBE_TIMEOUT_MS) > 0 ? Number(env.SANAD_PROBE_TIMEOUT_MS) : 120000;
  const have = [], temporary = [];
  for (const family of FAMILIES) {
    // One plain word: a Windows .cmd shim runs through cmd.exe (runTool), and a plain word needs no quoting there.
    const r = runTool(bin, ['-p', '--model', family, 'ok'], { env, timeout });
    if (r.status === 0) have.push(family);
    else if (r.error || r.signal || r.status === null || PASSING.test(`${r.stdout || ''}\n${r.stderr || ''}`)) temporary.push(family);
  }
  if (!have.length || temporary.length) return { have, temporary, file: '', saved: false };
  const saved = readSaved(opts);
  const file = writeSaved({ ...saved, claude: { have }, codex: saved.codex && typeof saved.codex === 'object' ? saved.codex : { have: null }, at: new Date().toISOString() }, opts);
  return { have, temporary, file, saved: true };
}

function listText(opts = {}) {
  const saved = readSaved(opts);
  const one = (engine) => {
    const have = accountModels(engine, opts);
    const from = (opts.env || process.env)[SEAM[engine]] ? SEAM[engine] : saved[engine] ? modelsFile(opts) : '';
    return `${engine}: ${have ? [...have].join(', ') || 'none' : 'not known (each role keeps its pinned model)'}${from ? ` (from ${from.replace(/\\/g, '/')})` : ''}`;
  };
  return [one('claude'), one('codex'), ...(saved.at ? [`probed: ${saved.at}`] : [])].join('\n') + '\n';
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const usage = 'Usage: node models.mjs role <role> [--engine claude|codex] [--notes <dir>] | probe | drop <claude|codex> <model> | writer <notes dir> [--model <family>] | list\n';
  try {
    const [cmd, ...rest] = argv;
    const flag = (name) => { const at = rest.indexOf(name); return at >= 0 ? rest[at + 1] : undefined; };
    const plain = () => rest.filter((a, i) => !a.startsWith('--') && !(i > 0 && rest[i - 1].startsWith('--')));
    if (cmd === 'role') {
      const engine = flag('--engine') || 'claude';
      const role = plain()[0];
      if (!role) throw new Error('role needs a role name');
      const notes = flag('--notes');
      // 2026-12-12 (owner): a Codex role's launch names the model it runs on, in one line.
      const r = ROLES[role];
      const pick = engine === 'codex' && r && r.codex ? codexPick(r.codex) : null;
      const got = pick || roleModel(role, { engine, ...(notes ? { notes } : {}) });
      // 2026-12-12 (Codex re-check, PR 111 N12): a Codex role's one CODEX MODEL line says the model and why; the MODELS
      // line of a fallback said it a second time.
      if (pick) process.stderr.write(pick.line + '\n');
      if (engine === 'claude' && !got.model) { process.stderr.write(`MODELS: ${got.why}\n`); process.exitCode = 3; }
      else { process.stdout.write(got.model + '\n'); if (got.fallback && !pick) process.stderr.write(`MODELS: ${got.why}\n`); }
    } else if (cmd === 'writer') {
      const notes = plain()[0];
      if (!notes) throw new Error('writer needs the task\'s notes folder');
      const got = taskWriter(notes, { model: flag('--model') });
      if (!got) { process.stderr.write('MODELS: no family can write the code on this account\n'); process.exitCode = 3; }
      else process.stdout.write(got + '\n');
    } else if (cmd === 'probe') {
      const got = probe();
      process.stdout.write(got.saved ? `MODELS: claude has ${got.have.join(', ')} · saved in ${got.file.replace(/\\/g, '/')}\n`
        : got.temporary.length && got.temporary.length < FAMILIES.length ? `MODELS: ${got.temporary.join(', ')} did not answer in time or hit a passing error: nothing saved; the list before stays, and the next start asks again\n`
          : 'MODELS: no family answered (claude missing, not signed in or offline): nothing saved; each role keeps its pinned model\n');
    } else if (cmd === 'drop') {
      const file = dropModel(rest[0], rest[1]);
      process.stdout.write(`MODELS: ${rest[1]} taken out of the ${rest[0]} list · ${file.replace(/\\/g, '/')}\n`);
    } else if (cmd === 'list') {
      process.stdout.write(listText());
    } else throw new Error(cmd ? `unknown command '${cmd}'` : 'a command is required');
  } catch (error) {
    process.stderr.write('MODELS: ' + String(error.message).split('\n')[0] + '\n' + usage);
    process.exitCode = 2;
  }
}
