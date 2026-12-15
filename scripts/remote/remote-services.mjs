#!/usr/bin/env node
// remote-services.mjs — the services this task started on the second PC.
//
// 2026-12-15 (owner, 1.5.0 item 37): "The second PC's idle timer stops the task's test containers after 30 quiet minutes.
// That is fine. The fault: Sanad starts a run there without checking that the services the run needs are up. ... Rule:
// before every run on the second PC, the tool checks that the services this task started are up, starts the stopped ones,
// and holds them for the length of the run, by itself."
// The services a task started are the ones remote-preflight.sh brought up for it (--db: sanad.remoteDbContainer, --app:
// sanad.remoteAppContainer). After they are up, remote-preflight.sh records their labels here, in the task's notes folder
// (<notes>/remote-services.json, beside second-pc.json). The record holds the task's start time (task.json startedAt), so
// a record of an earlier task in the same work folder counts for nothing. remote-services.sh reads it before every run
// there (remote-sync.sh, evidence.mjs).
//
// This file is never copied to the second PC.
//
//   node remote-services.mjs record <work folder> <label>...   adds the labels (db, app) to this task's record
//   node remote-services.mjs list <work folder>                prints one label per line; nothing when the task has none
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { taskDirOf, readTask } from '../../skills/gate/scripts/notes-dir.mjs';

export const RECORD = 'remote-services.json';
export const VERSION = 1;
// The services remote-preflight.sh knows how to start: its --db and --app.
export const LABELS = Object.freeze(['db', 'app']);

const notesOf = (top) => { try { return taskDirOf(top) || ''; } catch { return ''; } };
const startOf = (notes) => { try { const t = readTask(notes); return t && typeof t.startedAt === 'string' ? t.startedAt : ''; } catch { return ''; } };
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

/** The labels of the services this task started on the second PC, in LABELS order; [] when none or no task. Never throws. */
export function servicesOf(top) {
  const notes = notesOf(top);
  const startedAt = notes ? startOf(notes) : '';
  if (!startedAt) return [];
  const rec = readJson(path.join(notes, RECORD));
  if (!rec || rec.version !== VERSION || rec.startedAt !== startedAt || !Array.isArray(rec.services)) return [];
  return LABELS.filter((l) => rec.services.includes(l));
}

/** Adds `labels` to this task's record. Returns the labels now recorded, or null when there is no task to record them in. */
export function recordServices(top, labels) {
  const notes = notesOf(top);
  const startedAt = notes ? startOf(notes) : '';
  if (!startedAt) return null;
  const all = LABELS.filter((l) => servicesOf(top).includes(l) || labels.includes(l));
  const file = path.join(notes, RECORD);
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify({ version: VERSION, startedAt, services: all, at: new Date().toISOString() }, null, 2) + '\n');
  fs.renameSync(temp, file);
  return all;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase();
if (isMain) {
  const [cmd, top, ...labels] = process.argv.slice(2);
  if (cmd === 'list' && top) { for (const l of servicesOf(top)) console.log(l); }
  else if (cmd === 'record' && top && labels.length && labels.every((l) => LABELS.includes(l))) {
    try { recordServices(top, labels); } catch (e) { console.error(`remote-services: not recorded (${e.code || e.message})`); process.exitCode = 1; }
  } else { console.error(`usage: remote-services.mjs list <work folder> | record <work folder> ${LABELS.join('|')}...`); process.exitCode = 2; }
}
