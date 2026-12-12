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
// Each item is one bullet line, "- <date> · <what>", the shape review-brief.mjs reads as known problems. A done item ends
// with the status part " · status: closed" (or fixed, merged), written by `close` (F25: a word in the text never marks it
// done). An item already in the file (same words, any case, any date, done or not) is never added twice.
// `sanad.outsideList` is no longer read (a retired setting).
//
//   node backlog.mjs path [--repo <path>]                      the backlog file of this repository
//   node backlog.mjs add [--repo <path>] --item "<what>" ...   add items (each --item one line); prints what was added
//   node backlog.mjs show [--repo <path>]                      the file's path and its items
//   node backlog.mjs close [--repo <path>] --item "<what>" [--status closed|fixed|merged]   mark one item done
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
// The real path of a file or folder that may not exist yet: the nearest part that exists (a link included) resolved,
// then the rest as written. 2026-12-12 (Codex review PR 110 F20): a link that points nowhere was "missing", so the part
// before it was checked and the write then followed the link; it is refused now, as its target cannot be checked.
const realUp = (p) => {
  let at = path.resolve(p);
  const rest = [];
  for (;;) {
    let exists = false;
    try { fs.lstatSync(at); exists = true; } catch { /* not there */ }
    if (exists) {
      try { return path.join(fs.realpathSync.native(at), ...rest); }
      catch { throw new Error(`${at.replace(/\\/g, '/')} is a link that points nowhere: the backlog's place cannot be checked. Set SANAD_STATE_DIR to a plain folder outside the repository`); }
    }
    const up = path.dirname(at);
    if (up === at) return path.join(at, ...rest);
    rest.unshift(path.basename(at));
    at = up;
  }
};
// 2026-12-12 (Codex review PR 110 F19): `rel.startsWith('..')` read a repository folder named `..cache` as outside it.
// Only a first path part that is exactly `..` (or another drive) is outside.
const within = (outer, inner) => { const rel = path.relative(outer, inner); return rel === '' || (rel.split(/[\\/]/)[0] !== '..' && !path.isAbsolute(rel)); };
const same = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);

// Every checkout of the repository that holds `top` (the main checkout and each linked work tree), and its common git
// folder, by real path; [] outside git.
function checkouts(top) {
  const abs = path.resolve(String(top || '.'));
  const tree = gitOr(abs, ['rev-parse', '--show-toplevel']);
  if (!tree) return [];
  const listed = gitOr(tree, ['worktree', 'list', '--porcelain']).split(/\r?\n/).filter((l) => l.startsWith('worktree ')).map((l) => l.slice('worktree '.length).trim());
  const common = gitOr(tree, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  return [...new Set([tree, mainCheckout(top), common, ...listed].filter(Boolean).map(real))];
}

/** The checkout of the repository (any work tree, the main checkout, or the git folder) the path lies in, by real path; '' when outside all. */
function insideRepo(top, target) {
  const at = same(realUp(target));
  return checkouts(top).find((dir) => within(same(dir), at)) || '';
}

/** The repository folder (any checkout of it) the Sanad state folder lies in, or '' when it lies outside all of them. */
export function stateInside(top, env = process.env) {
  return insideRepo(top, stateOf(env));
}
// The state folder, and the backlog file's real place (its folder or the file may be a link), must both be outside the
// repository (F20: a `backlog` folder linked to the repository's docs/ passed the state folder check).
const refuseInside = (top, env) => {
  const dir = stateInside(top, env);
  if (dir) throw new Error(`the Sanad state folder ${stateOf(env).replace(/\\/g, '/')} is inside the repository ${dir.replace(/\\/g, '/')}: Sanad never writes its own files there. Set SANAD_STATE_DIR to an absolute folder outside the repository`);
  const file = backlogFile(top, env);
  const hit = insideRepo(top, file);
  if (hit) throw new Error(`the backlog file ${file.replace(/\\/g, '/')} leads to ${realUp(file).replace(/\\/g, '/')}, inside the repository ${hit.replace(/\\/g, '/')}: Sanad never writes its own files there. Set SANAD_STATE_DIR to a plain folder outside the repository`);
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

// 2026-12-12 (Codex review PR 110 F25): an open item "Wrong total for CLOSED orders" was read as decided, because any
// upper-case CLOSED, FIXED or MERGED word marked a line done. A backlog line is done only by the status part this tool
// writes (`backlog.mjs close`): a last part " · status: closed" (or fixed, merged). review-brief.mjs reads it so.
export const STATUSES = ['closed', 'fixed', 'merged'];
const STATUS_PART = /\s·\s+status:\s*(closed|fixed|merged)\s*$/i;
/** The status of a backlog line ('closed', 'fixed' or 'merged'), or '' when it is open. */
export const backlogStatus = (line) => { const m = STATUS_PART.exec(String(line ?? '').trimEnd()); return m ? m[1].toLowerCase() : ''; };

// One item's words: one line, no bullet mark, no leading date part, no status part. The key compares them without case.
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export function itemText(item) {
  const raw = item && typeof item === 'object' ? [item.what, item.where].filter(Boolean).join(' — ') : item;
  const parts = String(raw ?? '').replace(/\s+/g, ' ').trim().replace(/^[-*]\s+/, '').replace(STATUS_PART, '').split(' · ');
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
    const head = fs.existsSync(file) ? '' : `# Sanad backlog — ${mainCheckout(top).replace(/\\/g, '/')}\n\nWork outside a ticket, one line each. A done line ends with " · status: closed" (or fixed, merged): node backlog.mjs close --item "<what>".\n\n`;
    const day = now.toISOString().slice(0, 10);
    fs.appendFileSync(file, head + added.map((t) => `- ${day} · ${t}\n`).join(''));
  }
  return { file, added, skipped };
}

/**
 * Marks one item done: its line gets the status part " · status: <status>" (an earlier status part is replaced).
 * Returns { file, text, status }. Throws when the item is not in the file or the status is not closed, fixed or merged.
 */
export function closeInBacklog(top, item, status = 'closed', env = process.env) {
  const s = String(status || '').toLowerCase();
  if (!STATUSES.includes(s)) throw new Error(`--status is one of ${STATUSES.join(', ')}`);
  refuseInside(top, env);
  const file = backlogFile(top, env);
  const want = keyOf(item);
  if (!want) throw new Error('close needs --item "<what>"');
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { throw new Error(`no backlog file yet: ${file.replace(/\\/g, '/')}`); }
  const rows = text.split('\n');
  const at = rows.findIndex((l) => /^\s*[-*]\s+/.test(l) && keyOf(l.replace(/\r$/, '')) === want);
  if (at < 0) throw new Error(`no backlog item "${itemText(item)}" (list them: backlog.mjs show)`);
  const cr = rows[at].endsWith('\r') ? '\r' : '';
  rows[at] = rows[at].replace(/\r$/, '').trimEnd().replace(STATUS_PART, '') + ` · status: ${s}` + cr;
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, rows.join('\n'));
  fs.renameSync(temp, file);
  return { file, text: itemText(rows[at]), status: s };
}

function parse(argv) {
  const o = { command: argv[0], items: [] };
  if (!['path', 'add', 'show', 'close'].includes(o.command)) throw new Error('give one of: path, add, show, close');
  for (let i = 1; i < argv.length; i += 2) {
    const k = argv[i], v = argv[i + 1];
    if (!['--repo', '--item', '--status'].includes(k) || v === undefined) throw new Error('Unknown or empty option: ' + k);
    if (k === '--item') o.items.push(v); else if (k === '--status') o.status = v; else o.repo = v;
  }
  if (o.command === 'add' && !o.items.some((x) => itemText(x))) throw new Error('add needs --item "<what>"');
  if (o.command === 'close' && (o.items.length !== 1 || !itemText(o.items[0]))) throw new Error('close needs one --item "<what>"');
  if (!['add', 'close'].includes(o.command) && o.items.length) throw new Error('--item is for add and close only');
  if (o.command !== 'close' && o.status !== undefined) throw new Error('--status is for close only');
  return o;
}

export function main(argv = process.argv.slice(2), out = (s) => process.stdout.write(s), env = process.env) {
  const o = parse(argv);
  const top = path.resolve(o.repo || process.cwd());
  refuseInside(top, env);
  const file = backlogFile(top, env).replace(/\\/g, '/');
  if (o.command === 'path') { out(file + '\n'); return 0; }
  if (o.command === 'show') {
    let raw = '';
    try { raw = fs.readFileSync(file, 'utf8'); } catch { /* no file yet */ }
    const items = raw.split(/\r?\n/).filter((l) => /^\s*[-*]\s+/.test(l) && itemText(l)).map((l) => itemText(l) + (backlogStatus(l) ? ` (${backlogStatus(l)})` : ''));
    out(`BACKLOG: ${file} · ${items.length} item(s)\n` + items.map((t) => `- ${t}\n`).join(''));
    return 0;
  }
  if (o.command === 'close') {
    const r = closeInBacklog(top, o.items[0], o.status || 'closed', env);
    out(`BACKLOG: ${file} · ${r.status}: ${r.text}\n`);
    return 0;
  }
  const r = addToBacklog(top, o.items, env);
  out(`BACKLOG: ${file} · ${r.added.length} added, ${r.skipped.length} already there\n` + r.added.map((t) => `ADDED: ${t}\n`).join(''));
  return 0;
}

if (isMain(import.meta.url)) {
  try { process.exitCode = main(); }
  catch (error) {
    process.stderr.write('BACKLOG: ' + error.message + '\nUsage: node backlog.mjs path|show [--repo <path>] | add [--repo <path>] --item "<what>" [--item "<what>" ...] | close [--repo <path>] --item "<what>" [--status closed|fixed|merged]\n');
    process.exitCode = 2;
  }
}
