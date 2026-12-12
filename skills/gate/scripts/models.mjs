#!/usr/bin/env node
// models.mjs — which model each Sanad role runs on, in the models this account really has.
//
// 2026-12-12 (owner, PR 3 items 1 and 2): every Claude role names a family alias (fable, opus, sonnet), and a launch on a
// family the account does not have was refused, and the review stopped. Now the account's models are known, and a role
// whose family is missing runs on the next family of its fallback order. Haiku is never used.
//   - The account's models, in this order: the test seams (SANAD_ACCOUNT_MODELS for Claude families,
//     SANAD_ACCOUNT_CODEX_MODELS for Codex model ids; comma lists, tests only) → <state>/models.json
//     ({ claude: { have: [...] }, codex: { have: [...] }, at }), written by `models.mjs probe` (one tiny
//     `claude -p --model <alias>` per family) or by `models.mjs drop <engine> <model>` after a launch was refused for its
//     model → not known (null): every role keeps its pinned family, as before.
//   - Fallback, no Haiku: fable → opus → sonnet; opus → fable → sonnet; sonnet → opus → fable.
//   - Codex: a role's model id not in the account's list gives no `-m` (Codex's own default model), with one line.
//   - The second reviewer (D2, a Claude task on a machine without Codex) runs on Fable, else Sonnet, never on Opus (the
//     writer of the code). Neither in the account: a blocker, never an Opus seat.
// <state> is SANAD_STATE_DIR (made absolute), else ~/.claude/state. No git setting is read or written.
//
// Usage: node models.mjs role <role> [--engine claude|codex]   prints the model (alias or Codex id); exit 3 when none
//        node models.mjs probe                                  asks claude once per family and saves the list
//        node models.mjs drop <claude|codex> <model>            takes one model out of the saved list
//        node models.mjs list                                   prints what is known
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isMain } from './is-main.mjs';

export const FAMILIES = ['fable', 'opus', 'sonnet'];
export const FALLBACK = {
  fable: ['fable', 'opus', 'sonnet'],
  opus: ['opus', 'fable', 'sonnet'],
  sonnet: ['sonnet', 'opus', 'fable'],
};
// The roles of engines.md's table, the second reviewer, and the remote roles of orca-launch.sh. `claude`: the pinned
// family; `agent`: the Claude agent type; `codex`: the Codex role file (~/.codex/agents/<name>.toml), null where a Codex
// session uses its own default.
export const ROLES = {
  main: { claude: 'opus', agent: '', codex: null },
  boss: { claude: 'fable', agent: 'sanad:routing-boss', codex: 'sanad-boss' },
  risk: { claude: 'opus', agent: 'sanad:independent-reviewer', codex: 'sanad-risk-reviewer' },
  whole: { claude: 'sonnet', agent: 'sanad:routine-reviewer', codex: 'sanad-reviewer' },
  recheck: { claude: 'sonnet', agent: 'sanad:recheck-reviewer', codex: 'sanad-reviewer' },
  secondLook: { claude: 'opus', agent: 'sanad:second-look', codex: 'sanad-expert' },
  noteCheck: { claude: 'opus', agent: 'sanad:note-checker', codex: 'sanad-expert' },
  expert: { claude: 'opus', agent: 'sanad:braintrust-expert', codex: 'sanad-expert' },
  practical: { claude: 'sonnet', agent: 'sanad:braintrust-expert-sonnet', codex: 'sanad-practical-expert' },
  worker: { claude: 'sonnet', agent: 'sanad:sonnet-worker', codex: 'sanad-worker' },
  second: { claude: 'fable', agent: 'sanad:second-reviewer', codex: null },
  // orca-launch.sh --role (its own names; recheck above is the same role)
  code: { claude: 'opus', agent: '', codex: null },
  'risk-review': { claude: 'opus', agent: '', codex: null },
  review: { claude: 'sonnet', agent: '', codex: null },
  chore: { claude: 'sonnet', agent: '', codex: null },
  tests: { claude: 'sonnet', agent: '', codex: null },
  judge: { claude: 'fable', agent: '', codex: null },
};
export const SECOND_AGENTS = { fable: 'sanad:second-reviewer', sonnet: 'sanad:second-reviewer-sonnet' };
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
  const gone = goneOf(saved, engine);
  return new Set(e.have.map((m) => String(m).toLowerCase()).filter((m) => !gone.has(m)));
}
// The models known to be gone while the list itself is not known (a drop with no list saved).
function knownGone(engine, opts) {
  const seam = (opts.env || process.env)[SEAM[engine]];
  return seam !== undefined && String(seam).trim() !== '' ? new Set() : goneOf(readSaved(opts), engine);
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

/** The model of a Codex role file name (sanad-*): { model ('' = Codex's default), fallback, why }. */
export function codexModelFor(codexRole, opts = {}) {
  const id = codexRoleId(codexRole, opts);
  if (!id) return { model: '', fallback: false, why: `no model setting found for ${codexRole}` };
  const have = accountModels('codex', opts);
  const gone = knownGone('codex', opts);
  if ((have && !have.has(id.toLowerCase())) || gone.has(id.toLowerCase())) return { model: '', fallback: true, why: `${id}, the model of ${codexRole}, is not in this account's Codex models` };
  return { model: id, fallback: false, why: `${codexRole}: ${id}` };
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

/** The second reviewer (D2): { agent, model, why } on Fable, else Sonnet; { blocker } when neither can be used. It never
 *  runs on Opus, nor on the family the code writer (the main role, Opus or its fallback) runs on (review note 2). */
export function secondReviewer(opts = {}) {
  const have = accountModels('claude', opts);
  const gone = knownGone('claude', opts);
  const writer = pickFamily(ROLES.main.claude, opts).model;
  const can = (f) => f !== writer && !gone.has(f) && (!have || have.has(f));
  const writes = writer && writer !== 'opus' ? ` (${writer} writes the code on this account)` : '';
  if (can('fable')) return { agent: SECOND_AGENTS.fable, model: 'fable', why: have ? 'Fable is in the account' : 'the account\'s models are not known: Fable, the pinned family' };
  if (can('sonnet')) return { agent: SECOND_AGENTS.sonnet, model: 'sonnet', why: `${writer === 'fable' ? 'Fable writes the code on this account' : 'Fable is not in the account'}: the second reviewer runs on Sonnet` };
  const inAccount = (f) => !gone.has(f) && (!have || have.has(f));
  if (!inAccount('fable') && !inAccount('sonnet')) return { blocker: 'SECOND REVIEWER BLOCKED: neither Fable nor Sonnet is in this account, and the second reviewer never runs on Opus (the model that wrote the code). Install Codex, or run on an account with Fable or Sonnet; then write the plan again.' };
  return { blocker: `SECOND REVIEWER BLOCKED: the only model left for the second reviewer is the one that writes the code${writes}, and the second reviewer never runs on the code writer's model or on Opus. Install Codex, or run on an account with Fable or Sonnet beside the writer; then write the plan again.` };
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

function writeSaved(saved, opts) {
  const file = modelsFile(opts);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(saved, null, 2) + '\n');
  fs.renameSync(tmp, file);
  return file;
}

/** Takes `model` out of the saved list of `engine` (a launch was refused for it). Returns the saved file. */
export function dropModel(engine, model, opts = {}) {
  if (!ENGINES.includes(engine)) throw new Error('engine must be one of ' + ENGINES.join(', '));
  const name = String(model || '').trim().toLowerCase();
  if (!name) throw new Error('drop needs a model name');
  if (engine === 'claude' && !FAMILIES.includes(name)) throw new Error(`a Claude model is a family: ${FAMILIES.join(', ')}`);
  const saved = readSaved(opts);
  const e = saved[engine] && typeof saved[engine] === 'object' ? { ...saved[engine] } : {};
  if (Array.isArray(e.have)) e.have = e.have.filter((m) => String(m).toLowerCase() !== name);
  else if (engine === 'claude') e.have = FAMILIES.filter((f) => f !== name);
  else e.gone = [...new Set([...(Array.isArray(e.gone) ? e.gone : []), name])];
  saved[engine] = e;
  return writeSaved(saved, opts);
}

/** Asks claude once per family (`claude -p --model <alias>`) and saves the families that answered. The binary seam is
 * SANAD_CLAUDE_BIN. When no family answers (claude missing, not signed in, offline) nothing is saved. */
export function probe(opts = {}) {
  const env = opts.env || process.env;
  const bin = env.SANAD_CLAUDE_BIN || 'claude';
  const have = [];
  for (const family of FAMILIES) {
    // One plain word: a Windows .cmd shim runs through the shell, which would split a sentence into many arguments.
    const r = spawnSync(bin, ['-p', '--model', family, 'ok'], { env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000, shell: process.platform === 'win32' && !/\.exe$/i.test(bin) });
    if (r.status === 0) have.push(family);
  }
  if (!have.length) return { have, file: '', saved: false };
  const saved = readSaved(opts);
  const file = writeSaved({ ...saved, claude: { have }, codex: saved.codex && typeof saved.codex === 'object' ? saved.codex : { have: null }, at: new Date().toISOString() }, opts);
  return { have, file, saved: true };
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
  const usage = 'Usage: node models.mjs role <role> [--engine claude|codex] | probe | drop <claude|codex> <model> | list\n';
  try {
    const [cmd, ...rest] = argv;
    if (cmd === 'role') {
      const at = rest.indexOf('--engine');
      const engine = at >= 0 ? rest[at + 1] : 'claude';
      const role = rest.find((a, i) => !a.startsWith('--') && !(at >= 0 && i === at + 1));
      if (!role) throw new Error('role needs a role name');
      const got = roleModel(role, { engine });
      if (engine === 'claude' && !got.model) { process.stderr.write(`MODELS: ${got.why}\n`); process.exitCode = 3; }
      else { process.stdout.write(got.model + '\n'); if (got.fallback) process.stderr.write(`MODELS: ${got.why}\n`); }
    } else if (cmd === 'probe') {
      const got = probe();
      process.stdout.write(got.saved ? `MODELS: claude has ${got.have.join(', ')} · saved in ${got.file.replace(/\\/g, '/')}\n` : 'MODELS: no family answered (claude missing, not signed in or offline): nothing saved; each role keeps its pinned model\n');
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
