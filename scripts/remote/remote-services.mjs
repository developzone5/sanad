#!/usr/bin/env node
// remote-services.mjs — the services this task started on the second PC.
//
// 2026-12-15 (owner, 1.5.0 item 37): "The second PC's idle timer stops the task's test containers after 30 quiet minutes.
// That is fine. The fault: Sanad starts a run there without checking that the services the run needs are up. ... Rule:
// before every run on the second PC, the tool checks that the services this task started are up, starts the stopped ones,
// and holds them for the length of the run, by itself."
// The services a task started are the ones remote-preflight.sh brought up for it (--db: sanad.remoteDbContainer, --app:
// sanad.remoteAppContainer). remote-services.sh reads the record before every run there (remote-sync.sh, evidence.mjs).
// 2026-12-16 (Codex review PR 113, family 16): the record held labels only, so a later run started whatever container the
// git config named then (B2); it was read-merged-written by two preflights at once with no lock (B11), written after the
// last service (B10), for the task found at that late moment (B12), and its failure still gave READY (B9); an unreadable
// record read as "started nothing" (B8). Now:
//   - one file per service, <notes>/remote-services/<label>.json, holding the exact container name and the task's start
//     time (task.json startedAt). Each preflight writes only its own file (temp, then rename): no read-merge-write.
//   - record is given the task remote-preflight.sh read once at its start, and writes only while the work folder's task
//     pointer still names that task; otherwise, or when the write fails, it exits 1 ("not recorded").
//   - list answers only what is certain: exit 0 with the labels (maybe none), or exit 3.
// 2026-12-16 round 2 (family 16): a record is a plain file in a plain folder (lstat) naming its host, the task's start
// time and a plain container; an earlier task's record (another real start time) is ignored, anything else is not sure.
// It is written under a lock folder; a task that changed by the rename puts the earlier file back and fails.
//
// This file is never copied to the second PC.
//
//   node remote-services.mjs task <work folder>      prints "<startedAt><TAB><notes folder>" (exit 0), or exit 1: no task
//   node remote-services.mjs record <work folder> <notes folder> <startedAt> <host> <label> <container>
//                                                    records one service for that task (exit 0), or exit 1: not recorded
//   node remote-services.mjs list <work folder>      one label per line (exit 0; nothing when none), or exit 3: unsure
//   node remote-services.mjs names <work folder> [<notes folder> <startedAt> <host>]
//                                                    "<label> <container>" per line, with list's exit codes; with a task
//                                                    and host, only while the pointer names that task and every record
//                                                    was made on that host
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { taskDirOf, readTask } from '../../skills/gate/scripts/notes-dir.mjs';

// The folder in the notes folder that holds one record file per service.
export const RECORD = 'remote-services';
export const VERSION = 1;
// The services remote-preflight.sh knows how to start: its --db and --app.
export const LABELS = Object.freeze(['db', 'app']);
// A plain container name, as remote-preflight.sh accepts it.
const NAME = /^[A-Za-z0-9_.-]+$/;
const LOCK = 'record.lock';

// A plain file's JSON (lstat: a link is no record), or null.
const readJson = (file) => { try { return fs.lstatSync(file).isFile() ? JSON.parse(fs.readFileSync(file, 'utf8')) : null; } catch { return null; } };
const plainDir = (dir) => { const st = fs.lstatSync(dir); if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`${dir} is not a plain folder`); };
const put = (file, data) => {
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try { fs.writeFileSync(temp, data, { flag: 'wx' }); fs.renameSync(temp, file); } catch (e) { fs.rmSync(temp, { force: true }); throw e; }
};
const CHANGED = 'the task of this work folder changed since the start';
const sameDir = (a, b) => {
  const f = (p) => path.resolve(p).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? f(a).toLowerCase() === f(b).toLowerCase() : f(a) === f(b);
};
const why = (e) => (e && (e.code || e.message)) || String(e);

/** This work folder's task: { notes, startedAt }. Throws (with the reason) when there is none or it cannot be read. */
export function taskOf(top) {
  let notes = '';
  try { notes = taskDirOf(top) || ''; } catch (e) { throw new Error(`the task pointer of ${top} could not be read (${why(e)})`); }
  if (!notes) throw new Error(`${top} has no task`);
  let task = null;
  try { task = readTask(notes); } catch (e) { throw new Error(`the task in ${notes} could not be read (${why(e)})`); }
  if (!task || typeof task.startedAt !== 'string' || !task.startedAt) throw new Error(`the task in ${notes} has no start time`);
  return { notes: path.resolve(notes), startedAt: task.startedAt };
}

/**
 * What this task recorded. { state: 'none', labels: [], names: {} } when certain it recorded nothing; { state: 'labels',
 * labels, names: { label: container } } when every record file is valid; { state: 'unsure', why } otherwise. Never throws.
 * `want` ({ notes, startedAt, host }): the task the caller read at its start, and the host it runs on.
 */
export function servicesState(top, want = null) {
  const unsure = (text) => ({ state: 'unsure', labels: [], names: {}, why: text });
  let notes = '';
  try { notes = taskDirOf(top) || ''; } catch (e) { return unsure(`the task pointer of ${top} could not be read (${why(e)})`); }
  if (!notes) return want ? unsure(CHANGED) : { state: 'none', labels: [], names: {} };
  const dir = path.join(notes, RECORD);
  let files = [];
  try { plainDir(dir); files = fs.readdirSync(dir); } catch (e) { if (e.code !== 'ENOENT') return unsure(`${dir} could not be read as a plain folder (${why(e)})`); }
  const labels = LABELS.filter((l) => files.includes(`${l}.json`));
  let startedAt = '';
  try { startedAt = String(readTask(notes)?.startedAt || ''); } catch { startedAt = ''; }
  if (want && (!sameDir(notes, want.notes) || startedAt !== want.startedAt)) return unsure(CHANGED);
  if (labels.length && !startedAt) return unsure(`the task in ${notes} could not be read, so whose services ${dir} holds is not known`);
  const names = {};
  for (const l of labels) {
    const file = path.join(dir, `${l}.json`), rec = readJson(file);
    // An earlier task's record (another real start time) is not this task's: ignored, never removed by hand.
    if (rec && typeof rec.startedAt === 'string' && rec.startedAt !== startedAt && Number.isFinite(Date.parse(rec.startedAt))) continue;
    if (!rec || rec.version !== VERSION || rec.label !== l || rec.startedAt !== startedAt || !NAME.test(String(rec.container))
      || !/^\S+$/.test(String(rec.host)) || (want && rec.host !== want.host)) {
      return unsure(`${file} is not a record of this task (version ${VERSION}, start ${startedAt}${want ? `, made on ${want.host}` : ''}); if no service of this task is up there, remove it`);
    }
    names[l] = rec.container;
  }
  const own = LABELS.filter((l) => l in names);
  return { state: own.length ? 'labels' : 'none', labels: own, names };
}

/**
 * Records one service of the task `task` ({ notes, startedAt }, read once by the caller at its start) made on `host`,
 * under a lock folder, only while this work folder's task pointer still names that task, before and after the rename.
 * Throws (nothing recorded; a file that was there before is put back) otherwise or when the write fails.
 */
export function recordService(top, task, host, label, container) {
  if (!LABELS.includes(label)) throw new Error(`no such service: ${label}`);
  if (typeof container !== 'string' || !NAME.test(container)) throw new Error(`not a plain container name: ${container}`);
  if (typeof host !== 'string' || !/^\S+$/.test(host)) throw new Error(`not a plain host name: ${host}`);
  if (!task || typeof task.notes !== 'string' || !task.notes || typeof task.startedAt !== 'string' || !task.startedAt) throw new Error('no task was read at the start');
  const same = () => { try { const now = taskOf(top); return sameDir(now.notes, task.notes) && now.startedAt === task.startedAt; } catch { return false; } };
  if (!same()) throw new Error(CHANGED);
  const dir = path.join(task.notes, RECORD), file = path.join(dir, `${label}.json`), lock = path.join(dir, LOCK);
  try { fs.mkdirSync(dir); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  plainDir(dir);
  for (const end = Date.now() + 3000; ;) {
    try { fs.mkdirSync(lock); break; } catch (e) {
      if (e.code !== 'EEXIST' || Date.now() > end) throw new Error(`${lock} is held by another record being written; if no preflight runs, remove that folder`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
  try {
    let before = null;
    try { if (!fs.lstatSync(file).isFile()) throw new Error(`${file} is not a plain file`); before = fs.readFileSync(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (!same()) throw new Error(CHANGED);
    put(file, JSON.stringify({ version: VERSION, label, container, host, startedAt: task.startedAt, at: new Date().toISOString() }, null, 2) + '\n');
    if (!same()) {
      if (before === null) fs.rmSync(file, { force: true }); else put(file, before);
      throw new Error(CHANGED);
    }
  } finally { fs.rmSync(lock, { recursive: true, force: true }); }
  return { label, container };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase();
if (isMain) {
  const [cmd, top, ...rest] = process.argv.slice(2);
  if ((cmd === 'list' && top && !rest.length) || (cmd === 'names' && top && (rest.length === 0 || rest.length === 3))) {
    const s = servicesState(top, rest.length ? { notes: rest[0], startedAt: rest[1], host: rest[2] } : null);
    if (s.state === 'unsure') { console.error(`remote-services: unsure — ${s.why}`); process.exitCode = 3; }
    else for (const l of s.labels) console.log(cmd === 'list' ? l : `${l} ${s.names[l]}`);
  } else if (cmd === 'task' && top && !rest.length) {
    try { const t = taskOf(top); console.log(`${t.startedAt}\t${t.notes}`); } catch (e) { console.error(`remote-services: no task — ${e.message}`); process.exitCode = 1; }
  } else if (cmd === 'record' && top && rest.length === 5) {
    const [notes, startedAt, host, label, container] = rest;
    try { recordService(top, { notes, startedAt }, host, label, container); console.log(`recorded ${label} ${container}`); }
    catch (e) { console.error(`remote-services: not recorded — ${e.message}`); process.exitCode = 1; }
  } else {
    console.error(`usage: remote-services.mjs list|task <work folder> | names <work folder> [<notes folder> <startedAt> <host>] | record <work folder> <notes folder> <startedAt> <host> ${LABELS.join('|')} <container>`);
    process.exitCode = 2;
  }
}
