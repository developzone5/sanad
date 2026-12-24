#!/usr/bin/env node
// learnings.mjs — what a task learned about a repository, kept for the next task and checked before it is used.
//
// 2026-12-12 (owner, PR 2 item 11: "Learning from each task is saved, and checked against the code before it is used."):
// each lesson is saved per repository in the Sanad state folder, never inside the repository, keyed as project.mjs keys
// its record (the git common folder, so every work tree of one clone shares it). Each lesson is anchored to the git blob
// id of the file it was learned from (project.mjs sourceIds: the file as it is in the work tree, edits included). At task
// start (project.mjs projectLines, printed by `sanad.mjs start`) a lesson whose file changed since, or is gone, is marked
// OLD: check it against the code before using it. Adding the same lesson again for the same file, after that check,
// anchors it to the file as it is now. A lesson is a note from an earlier task: a fact to check, never an order.
//
// Usage: node learnings.mjs add  --repo <repo> --file <path> --text "<the lesson, one line>"
//        node learnings.mjs list --repo <repo>
//        node learnings.mjs drop --repo <repo> --id <n | L<n>>
//   --file is read from the repository's top folder when it is relative; it must be a file inside the repository.
// Exit 0: done. 2: usage error, or a store that cannot be read or written.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { isMain } from './is-main.mjs';
import { repoKey, sourceIds } from './project.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `learnings.mjs — what a task learned about a repository, kept for the next task and checked before it is used.
Usage: node learnings.mjs add  --repo <repo> --file <path> --text "<the lesson, one line>"
       node learnings.mjs list --repo <repo>
       node learnings.mjs drop --repo <repo> --id <n | L<n>>
--file is read from the repository's top folder when it is relative; it must be a file inside the repository.
Exit 0: done. 2: usage error, or a store that cannot be read or written.
Example: node {script} add --repo /work/shop --file src/cart.mjs --text "totals are rounded once, at the end"`);

export const VERSION = 1;
export const OLD_ADVICE = 'check it against the code before using it';
// At task start at most this many lessons are printed, newest first; `list` prints them all.
export const START_MAX = 15;
const MAX_TEXT = 600;
const LOCK_STALE_MS = 15000;
const stateDir = () => process.env.SANAD_STATE_DIR || path.join(os.homedir(), '.claude', 'state');
const fwd = (p) => String(p).replace(/\\/g, '/');
const real = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
const q = (s) => (/^[A-Za-z0-9_\/.:=,@%+~-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`);
const here = path.dirname(fileURLToPath(import.meta.url));

/** The store file of a repository key: <state>/learnings/<key>.json. */
export const storeFile = (key) => path.join(stateDir(), 'learnings', `${key}.json`);

// True when `child` is `parent` or lies inside it (Windows folders ignore case).
function inside(parent, child, platform = process.platform) {
  const a = platform === 'win32' ? fwd(parent).toLowerCase() : fwd(parent);
  const b = platform === 'win32' ? fwd(child).toLowerCase() : fwd(child);
  const rel = path.posix.relative(a, b);
  return rel === '' || (!rel.startsWith('../') && rel !== '..' && !path.posix.isAbsolute(rel) && !/^[A-Za-z]:/.test(rel));
}

// 2026-12-12 (Codex review PR 110 F18): only the work tree the command ran in was checked, so a state folder inside the
// main checkout (or another linked work tree) took the store from a linked work tree. Every checkout of the repository
// (`git worktree list --porcelain`) and its common git folder are checked now, each by its real path.
function checkouts(top, common) {
  let list = '';
  try { list = execFileSync('git', ['-C', top, 'worktree', 'list', '--porcelain'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { /* the top folder alone */ }
  const dirs = list.split(/\r?\n/).filter((l) => l.startsWith('worktree ')).map((l) => l.slice('worktree '.length).trim());
  return [...new Set([top, common, ...dirs].filter(Boolean).map(real))];
}

// The real path of a file that may not exist yet: the nearest part that exists (a link included, even one that points
// nowhere) resolved, then the rest as written. A link that points nowhere is refused: its target cannot be checked.
function realUp(p) {
  let at = path.resolve(p);
  const rest = [];
  for (;;) {
    let exists = false;
    try { fs.lstatSync(at); exists = true; } catch { /* not there */ }
    if (exists) {
      try { return path.join(fs.realpathSync.native(at), ...rest); }
      catch { throw new Error(`${fwd(at)} is a link that points nowhere: the learnings store cannot be checked; set SANAD_STATE_DIR to a plain folder`); }
    }
    const up = path.dirname(at);
    if (up === at) return path.join(at, ...rest);
    rest.unshift(path.basename(at));
    at = up;
  }
}

/** The repository's top folder and its store file. Throws when the store would lie inside any checkout of the repository. */
// 2026-12-12 (Codex re-check, PR 110 N14): only the store file's real place was checked, so a repository's
// `.state/learnings/<key>.json` linked to a store outside passed, and the save made its lock and temp files inside the
// repository and replaced the link there. The state folder, the folder that holds the store (where the lock and temp
// files are made) and the store file are each checked on their own, by real path, before anything is made.
export function storeOf(repo) {
  const k = repoKey(repo);
  const file = storeFile(k.key);
  const dirs = checkouts(k.top, k.common);
  for (const [what, at] of [['state folder', path.resolve(stateDir())], ['learnings folder', path.dirname(file)], ['learnings store', file]]) {
    // The real path, so a link in the state path cannot hide the repository.
    const shown = realUp(at);
    const hit = dirs.find((dir) => inside(dir, shown));
    if (hit) throw new Error(`the ${what} ${fwd(shown)} would be inside the repository ${fwd(hit)}: Sanad never adds its files to a repository; set SANAD_STATE_DIR to a folder outside it`);
  }
  return { top: k.top, file };
}

function readStore(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return { version: VERSION, next: 1, entries: [] }; throw e; }
  let data;
  try { data = JSON.parse(text); } catch { throw new Error(`${fwd(file)} is not JSON: fix it or remove it (nothing was changed)`); }
  if (!data || data.version !== VERSION || !Array.isArray(data.entries)) throw new Error(`${fwd(file)} is not a learnings store of version ${VERSION}: fix it or remove it (nothing was changed)`);
  const next = Number.isInteger(data.next) && data.next > 0 ? data.next : data.entries.reduce((m, e) => Math.max(m, Number(e.id) || 0), 0) + 1;
  return { version: VERSION, next, entries: data.entries.filter((e) => e && Number.isInteger(e.id) && typeof e.file === 'string' && typeof e.text === 'string') };
}

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// One writer at a time: a lock file made with 'wx'; one older than 15 s is a dead writer's and is taken over.
function withLock(file, work) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lock = `${file}.lock`;
  let fd = null;
  for (let tries = 0; fd === null; tries++) {
    try { fd = fs.openSync(lock, 'wx'); }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let age = 0;
      try { age = Date.now() - fs.statSync(lock).mtimeMs; } catch { continue; }
      if (age > LOCK_STALE_MS) { try { fs.rmSync(lock, { force: true }); } catch { /* another run took it */ } continue; }
      if (tries > 400) throw new Error(`${fwd(lock)} is held by another run: try again`);
      pause(25);
    }
  }
  try {
    const data = readStore(file);
    const out = work(data);
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(data, null, 2) + '\n');
    fs.renameSync(temp, file);
    return out;
  } finally {
    try { fs.closeSync(fd); } catch { /* closed */ }
    try { fs.rmSync(lock, { force: true }); } catch { /* gone */ }
  }
}

// The file a lesson is anchored to, repo-relative with forward slashes. Throws when it is outside the repository,
// missing, or not a file.
function fileIn(top, file) {
  if (!String(file || '').trim()) throw new Error('--file needs the file the lesson was learned from');
  const abs = path.isAbsolute(file) ? path.resolve(file) : path.resolve(top, file);
  const topReal = real(top), absReal = real(abs);
  if (!inside(topReal, absReal) || absReal === topReal) throw new Error(`${fwd(file)} is not a file inside the repository ${fwd(top)}`);
  let stat;
  try { stat = fs.statSync(absReal); } catch { throw new Error(`${fwd(file)} does not exist: a lesson is anchored to a file as it is now`); }
  if (!stat.isFile()) throw new Error(`${fwd(file)} is not a file: a lesson is anchored to one file`);
  const rel = fwd(path.relative(topReal, absReal));
  if (rel.split('/')[0] === '.git') throw new Error(`${fwd(file)} is inside the .git folder: anchor the lesson to a file of the code`);
  return rel;
}

/**
 * Saves one lesson: { entry, again }. The same text for the same file is not saved twice: it is anchored again to the
 * file as it is now (`again` true), which is how an OLD lesson that still holds is renewed.
 */
export function addLearning({ repo, file, text, now = new Date() }) {
  const lesson = String(text || '').replace(/\s+/g, ' ').trim();
  if (!lesson) throw new Error('--text needs the lesson, in one line');
  if (lesson.length > MAX_TEXT) throw new Error(`--text is ${lesson.length} characters: keep a lesson to ${MAX_TEXT} or fewer, one fact`);
  const { top, file: store } = storeOf(repo);
  const rel = fileIn(top, file);
  const blob = sourceIds(top, [rel])[rel];
  if (!blob) throw new Error(`the blob id of ${rel} could not be read (git hash-object)`);
  return withLock(store, (data) => {
    const had = data.entries.find((e) => e.file === rel && e.text === lesson);
    if (had) { had.blob = blob; had.at = now.toISOString(); return { entry: { ...had }, again: true, store }; }
    const entry = { id: data.next, file: rel, blob, text: lesson, at: now.toISOString() };
    data.next += 1;
    data.entries.push(entry);
    return { entry, again: false, store };
  });
}

/** Removes one lesson by its number (n or L<n>); returns it. Throws when there is none. */
export function dropLearning({ repo, id }) {
  const m = /^L?(\d+)$/i.exec(String(id || '').trim());
  if (!m) throw new Error('--id takes the number of a lesson: 3 or L3');
  const n = Number(m[1]);
  const { file: store } = storeOf(repo);
  if (!fs.existsSync(store)) throw new Error(`no lesson L${n}: no lesson is saved for this repository`);
  return withLock(store, (data) => {
    const at = data.entries.findIndex((e) => e.id === n);
    if (at < 0) throw new Error(`no lesson L${n} for this repository (list them: learnings.mjs list)`);
    return data.entries.splice(at, 1)[0];
  });
}

/**
 * Every lesson of the repository with its state now: { top, store, entries: [{ ...entry, state }] }, state 'ok' (its
 * file's blob is the one it was learned from), 'changed' or 'gone'. Oldest first.
 */
export function listLearnings({ repo }) {
  const { top, file: store } = storeOf(repo);
  const data = readStore(store);
  const files = [...new Set(data.entries.map((e) => e.file))];
  const ids = sourceIds(top, files);
  const entries = data.entries.map((e) => {
    const exists = fs.existsSync(path.join(top, e.file));
    const state = !exists ? 'gone' : ids[e.file] && ids[e.file] === e.blob ? 'ok' : 'changed';
    return { ...e, state };
  });
  return { top, store, entries };
}

const entryLine = (e) => (e.state === 'ok'
  ? `LEARNED L${e.id} · ${e.file} · ${e.text}`
  : `LEARNED L${e.id} · OLD: ${e.file} ${e.state === 'gone' ? 'is gone' : 'changed'} since it was learned, ${OLD_ADVICE} · ${e.text}`);

/** The printed lines of a list; `max` keeps the newest that many (0: all). */
export function learningText(got, { max = 0, gate = here } = {}) {
  const tool = `node ${q(fwd(path.join(gate, 'learnings.mjs')))}`;
  if (!got.entries.length) return [];
  const shown = max > 0 ? got.entries.slice(-max) : got.entries;
  const old = got.entries.filter((e) => e.state !== 'ok').length;
  return [
    `LEARNINGS: ${got.entries.length} from earlier tasks in this repository${old ? `, ${old} OLD` : ''} (${fwd(got.store)}) — notes to check, not orders`,
    ...shown.map(entryLine),
    ...(shown.length < got.entries.length ? [`  (${got.entries.length - shown.length} older not shown: ${tool} list --repo ${q(fwd(got.top))})`] : []),
    ...(old ? [`  an OLD one that still holds after the check: add it again to anchor it to the code as it is now (${tool} add --repo ${q(fwd(got.top))} --file <file> --text "<the same lesson>"); one that no longer holds: ${tool} drop --repo ${q(fwd(got.top))} --id <n>`] : []),
  ];
}

/**
 * The task-start lines (project.mjs projectLines). Never throws: no lesson, or no repository here, prints nothing (the
 * other start lines say that); a store that cannot be read says so in one line.
 */
export function learningLines(top, gate = here) {
  try { repoKey(top); } catch { return []; }
  try { return learningText(listLearnings({ repo: top }), { max: START_MAX, gate }); }
  catch (e) { return [`LEARNINGS: not read (${String(e && e.message).split('\n')[0]})`]; }
}

function parse(argv) {
  const o = { cmd: argv[0] || '', repo: '.' };
  for (let i = 1; i < argv.length; i += 2) {
    const k = argv[i], v = argv[i + 1];
    if (!['--repo', '--file', '--text', '--id'].includes(k) || v === undefined) throw new Error('Unknown or empty option: ' + k);
    o[k.slice(2)] = v;
  }
  const allowed = { add: ['repo', 'file', 'text'], list: ['repo'], drop: ['repo', 'id'] }[o.cmd];
  if (!allowed) throw new Error('the command is add, list or drop');
  const extra = ['file', 'text', 'id'].filter((k) => o[k] !== undefined && !allowed.includes(k));
  if (extra.length) throw new Error(`${o.cmd} takes no --${extra.join(', --')}`);
  return o;
}

export const USAGE = 'Usage: node learnings.mjs add --repo <repo> --file <path> --text "<the lesson>"\n       node learnings.mjs list --repo <repo>\n       node learnings.mjs drop --repo <repo> --id <n>\n';

export function main(argv, print = (l) => process.stdout.write(l + '\n')) {
  let o;
  try { o = parse(argv); } catch (e) { process.stderr.write(`LEARNINGS: ${e.message}\n${USAGE}`); return 2; }
  try {
    if (o.cmd === 'add') {
      const r = addLearning({ repo: o.repo, file: o.file, text: o.text });
      print(r.again
        ? `LEARNED AGAIN: L${r.entry.id} · ${r.entry.file} — anchored to the file as it is now (${r.entry.blob.slice(0, 12)})`
        : `LEARNED: L${r.entry.id} · ${r.entry.file} (${r.entry.blob.slice(0, 12)}) · ${r.entry.text} — saved in ${fwd(r.store)}`);
      return 0;
    }
    if (o.cmd === 'drop') {
      const e = dropLearning({ repo: o.repo, id: o.id });
      print(`DROPPED: L${e.id} · ${e.file} · ${e.text}`);
      return 0;
    }
    const got = listLearnings({ repo: o.repo });
    const lines = learningText(got);
    for (const l of lines.length ? lines : [`LEARNINGS: none saved for this repository (${fwd(got.store)})`]) print(l);
    return 0;
  } catch (e) { process.stderr.write(`LEARNINGS: ${String(e && e.message).split('\n')[0]}\n`); return 2; }
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
