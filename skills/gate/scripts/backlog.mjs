#!/usr/bin/env node
// backlog.mjs — one backlog file per repository: the work outside the ticket that the end list names.
//
// 2026-12-12 (owner, PR 2 FAST PATH item 14: "One backlog file"): the outside list was a file the owner had to name in
// `git config sanad.outsideList`, and the end list's outside-the-ticket items went nowhere unless he did. Now each
// repository has one backlog file at a fixed place under the Sanad state folder, never inside the repository:
//
//   <state>/backlog/<repository folder name>-<hash of the main checkout>.md
//
// <state> is SANAD_STATE_DIR (made absolute), else ~/.claude/state. A state folder inside the repository is refused (review
// F13): nothing is written, and the command says to set SANAD_STATE_DIR outside it. Every worktree of a repository shares
// the main checkout's file.
// Each item is one bullet line, "- <date> · <what>", the shape review-brief.mjs reads as known problems (a CLOSED,
// FIXED or MERGED word in a line marks it done). An item already in the file (same words, any case, any date, done
// or not) is never added twice. `sanad.outsideList` is no longer read (a retired setting).
//
//   node backlog.mjs path [--repo <path>]                      the backlog file of this repository
//   node backlog.mjs add [--repo <path>] --item "<what>" ...   add items (each --item one line); prints what was added
//   node backlog.mjs show [--repo <path>]                      the file's path and its items
// Exit 0: done. 2: usage error.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { isMain } from './is-main.mjs';

// Review F13 (2026-12-12): a relative SANAD_STATE_DIR ("state") was read from the folder the command ran in, so the backlog
// was written inside the project. The state folder is made absolute here, and a state folder inside the repository is
// refused (stateInside, addToBacklog, main): Sanad never adds its own files inside a project repository.
const stateOf = (env) => path.resolve((env && env.SANAD_STATE_DIR) || path.join(os.homedir(), '.claude', 'state'));
const gitOr = (dir, args) => {
  try { return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim(); } catch { return ''; }
};
const real = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
// The real path of a folder that may not exist yet: its nearest real parent, then the rest as written.
const realUp = (p) => { let at = path.resolve(p); const rest = []; while (!fs.existsSync(at)) { const up = path.dirname(at); if (up === at) return path.resolve(p); rest.unshift(path.basename(at)); at = up; } return path.join(real(at), ...rest); };
const within = (outer, inner) => { const rel = path.relative(outer, inner); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); };
const same = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);

/** The repository folder (work tree or main checkout) the Sanad state folder lies in, or '' when it lies outside both. */
export function stateInside(top, env = process.env) {
  const state = same(realUp(stateOf(env)));
  const abs = path.resolve(String(top || '.'));
  const tree = gitOr(abs, ['rev-parse', '--show-toplevel']);
  for (const dir of [tree ? real(tree) : '', tree ? mainCheckout(top) : ''].filter(Boolean)) if (within(same(dir), state)) return dir;
  return '';
}
const refuseInside = (top, env) => {
  const dir = stateInside(top, env);
  if (dir) throw new Error(`the Sanad state folder ${stateOf(env).replace(/\\/g, '/')} is inside the repository ${dir.replace(/\\/g, '/')}: Sanad never writes its own files there. Set SANAD_STATE_DIR to an absolute folder outside the repository`);
};

/** The main checkout of the repository a folder is in (a worktree gives its main checkout); outside git, the folder. */
export function mainCheckout(top) {
  const abs = path.resolve(String(top || '.'));
  const tree = gitOr(abs, ['rev-parse', '--show-toplevel']) || abs;
  const common = gitOr(tree, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  return real(common && path.basename(common) === '.git' ? path.dirname(path.resolve(common)) : tree);
}

/** The backlog file of the repository that holds `top`: a fixed path under the Sanad state folder. */
export function backlogFile(top, env = process.env) {
  const main = mainCheckout(top);
  const key = (process.platform === 'win32' ? main.toLowerCase() : main).replace(/\\/g, '/');
  const name = path.basename(main).replace(/[^A-Za-z0-9_.-]/g, '_') || 'repo';
  return path.join(stateOf(env), 'backlog', `${name}-${crypto.createHash('sha1').update(key).digest('hex').slice(0, 12)}.md`);
}

// One item's words: one line, no bullet mark, no leading date part. The key compares them without case.
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export function itemText(item) {
  const raw = item && typeof item === 'object' ? [item.what, item.where].filter(Boolean).join(' — ') : item;
  const parts = String(raw ?? '').replace(/\s+/g, ' ').trim().replace(/^[-*]\s+/, '').split(' · ');
  return (DATE.test(parts[0].trim()) ? parts.slice(1) : parts).join(' · ').trim();
}
const keyOf = (text) => itemText(text).toLowerCase();

/** The items of a backlog file, as written (each bullet line without its mark and date); [] when there is none. */
export function readBacklog(top, env = process.env) {
  let text = '';
  try { text = fs.readFileSync(backlogFile(top, env), 'utf8'); } catch { return []; }
  return text.split(/\r?\n/).filter((l) => /^\s*[-*]\s+/.test(l)).map(itemText).filter(Boolean);
}

/**
 * Appends each item not already in the file. Returns { file, added: [text], skipped: [text] }. An empty item is left
 * out. The file and its folder are made when missing; nothing is written when nothing is new.
 */
export function addToBacklog(top, items, env = process.env, now = new Date()) {
  refuseInside(top, env);
  const file = backlogFile(top, env);
  const known = new Set(readBacklog(top, env).map(keyOf));
  const added = [], skipped = [];
  for (const item of Array.isArray(items) ? items : [items]) {
    const text = itemText(item);
    if (!text) continue;
    if (known.has(keyOf(text))) { skipped.push(text); continue; }
    known.add(keyOf(text));
    added.push(text);
  }
  if (added.length) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const head = fs.existsSync(file) ? '' : `# Sanad backlog — ${mainCheckout(top).replace(/\\/g, '/')}\n\nWork outside a ticket, one line each. Mark a done line CLOSED, FIXED or MERGED.\n\n`;
    const day = now.toISOString().slice(0, 10);
    fs.appendFileSync(file, head + added.map((t) => `- ${day} · ${t}\n`).join(''));
  }
  return { file, added, skipped };
}

function parse(argv) {
  const o = { command: argv[0], items: [] };
  if (!['path', 'add', 'show'].includes(o.command)) throw new Error('give one of: path, add, show');
  for (let i = 1; i < argv.length; i += 2) {
    const k = argv[i], v = argv[i + 1];
    if (!['--repo', '--item'].includes(k) || v === undefined) throw new Error('Unknown or empty option: ' + k);
    if (k === '--item') o.items.push(v); else o.repo = v;
  }
  if (o.command === 'add' && !o.items.some((x) => itemText(x))) throw new Error('add needs --item "<what>"');
  if (o.command !== 'add' && o.items.length) throw new Error('--item is for add only');
  return o;
}

export function main(argv = process.argv.slice(2), out = (s) => process.stdout.write(s), env = process.env) {
  const o = parse(argv);
  const top = path.resolve(o.repo || process.cwd());
  refuseInside(top, env);
  const file = backlogFile(top, env).replace(/\\/g, '/');
  if (o.command === 'path') { out(file + '\n'); return 0; }
  if (o.command === 'show') {
    const items = readBacklog(top, env);
    out(`BACKLOG: ${file} · ${items.length} item(s)\n` + items.map((t) => `- ${t}\n`).join(''));
    return 0;
  }
  const r = addToBacklog(top, o.items, env);
  out(`BACKLOG: ${file} · ${r.added.length} added, ${r.skipped.length} already there\n` + r.added.map((t) => `ADDED: ${t}\n`).join(''));
  return 0;
}

if (isMain(import.meta.url)) {
  try { process.exitCode = main(); }
  catch (error) {
    process.stderr.write('BACKLOG: ' + error.message + '\nUsage: node backlog.mjs path|show [--repo <path>] | add [--repo <path>] --item "<what>" [--item "<what>" ...]\n');
    process.exitCode = 2;
  }
}
