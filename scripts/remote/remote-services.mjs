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
//   - list answers only what is certain: exit 0 with the labels (maybe none) when nothing is recorded or every file is a
//     valid record; exit 3 when a file is there but cannot be read, is of another version, or the task it belongs to cannot
//     be told. A file of an earlier task (another startedAt) counts for nothing.
//
// This file is never copied to the second PC.
//
//   node remote-services.mjs task <work folder>      prints "<startedAt><TAB><notes folder>" (exit 0), or exit 1: no task
//   node remote-services.mjs record <work folder> <notes folder> <startedAt> <label> <container>
//                                                    records one service for that task (exit 0), or exit 1: not recorded
//   node remote-services.mjs list <work folder>      one label per line (exit 0; nothing when none), or exit 3: unsure
//   node remote-services.mjs names <work folder>     "<label> <container>" per line, with list's exit codes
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
// The one-file record of the first 1.5.0 build (labels only). One of this task is not trusted: list answers unsure.
const OLD_RECORD = 'remote-services.json';

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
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
 */
export function servicesState(top) {
  const none = { state: 'none', labels: [], names: {} };
  const unsure = (text) => ({ state: 'unsure', labels: [], names: {}, why: text });
  let notes = '';
  try { notes = taskDirOf(top) || ''; } catch (e) { return unsure(`the task pointer of ${top} could not be read (${why(e)})`); }
  if (!notes) return none;   // no task in this work folder: none could record anything here
  const dir = path.join(notes, RECORD);
  let files = [];
  try { files = fs.readdirSync(dir); } catch (e) { if (e.code !== 'ENOENT') return unsure(`${dir} could not be read (${why(e)})`); }
  const own = LABELS.filter((l) => files.includes(`${l}.json`));
  const old = path.join(notes, OLD_RECORD);
  const hasOld = fs.existsSync(old);
  if (!own.length && !hasOld) return none;
  let startedAt = '';
  try { const t = readTask(notes); startedAt = t && typeof t.startedAt === 'string' ? t.startedAt : ''; } catch { startedAt = ''; }
  if (!startedAt) return unsure(`the task in ${notes} could not be read, so whose services ${dir} holds is not known`);
  if (hasOld) {
    const rec = readJson(old);
    if (!rec || typeof rec.startedAt !== 'string') return unsure(`${old} could not be read`);
    if (rec.startedAt === startedAt) return unsure(`${old} is a record of an earlier build, without container names`);
  }
  const names = {};
  for (const l of own) {
    const file = path.join(dir, `${l}.json`);
    const rec = readJson(file);
    if (!rec || rec.version !== VERSION || rec.label !== l || typeof rec.startedAt !== 'string' || typeof rec.container !== 'string' || !NAME.test(rec.container)) {
      return unsure(`${file} is not a readable record of version ${VERSION}`);
    }
    if (rec.startedAt === startedAt) names[l] = rec.container;
  }
  const labels = LABELS.filter((l) => l in names);
  return labels.length ? { state: 'labels', labels, names } : none;
}

/** The labels of the services this task started, in LABELS order. Throws when that cannot be told for certain. */
export function servicesOf(top) {
  const s = servicesState(top);
  if (s.state === 'unsure') throw new Error(s.why);
  return s.labels;
}

/**
 * Records one service of the task `task` ({ notes, startedAt }, read once by the caller at its start), only while this
 * work folder's task pointer still names that task. Throws (nothing recorded) otherwise or when the write fails.
 */
export function recordService(top, task, label, container) {
  if (!LABELS.includes(label)) throw new Error(`no such service: ${label}`);
  if (typeof container !== 'string' || !NAME.test(container)) throw new Error(`not a plain container name: ${container}`);
  if (!task || typeof task.notes !== 'string' || !task.notes || typeof task.startedAt !== 'string' || !task.startedAt) throw new Error('no task was read at the start');
  const now = taskOf(top);
  if (!sameDir(now.notes, task.notes) || now.startedAt !== task.startedAt) throw new Error('the task of this work folder changed since the start');
  const dir = path.join(task.notes, RECORD);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${label}.json`);
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify({ version: VERSION, label, container, startedAt: task.startedAt, at: new Date().toISOString() }, null, 2) + '\n');
    fs.renameSync(temp, file);
  } catch (e) { try { fs.rmSync(temp, { force: true }); } catch { /* nothing left to remove */ } throw e; }
  return { label, container };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase();
if (isMain) {
  const [cmd, top, ...rest] = process.argv.slice(2);
  if ((cmd === 'list' || cmd === 'names') && top && !rest.length) {
    const s = servicesState(top);
    if (s.state === 'unsure') { console.error(`remote-services: unsure — ${s.why}`); process.exitCode = 3; }
    else for (const l of s.labels) console.log(cmd === 'list' ? l : `${l} ${s.names[l]}`);
  } else if (cmd === 'task' && top && !rest.length) {
    try { const t = taskOf(top); console.log(`${t.startedAt}\t${t.notes}`); } catch (e) { console.error(`remote-services: no task — ${e.message}`); process.exitCode = 1; }
  } else if (cmd === 'record' && top && rest.length === 4) {
    const [notes, startedAt, label, container] = rest;
    try { recordService(top, { notes, startedAt }, label, container); console.log(`recorded ${label} ${container}`); }
    catch (e) { console.error(`remote-services: not recorded — ${e.message}`); process.exitCode = 1; }
  } else {
    console.error(`usage: remote-services.mjs list|names|task <work folder> | record <work folder> <notes folder> <startedAt> ${LABELS.join('|')} <container>`);
    process.exitCode = 2;
  }
}
