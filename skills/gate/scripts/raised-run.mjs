#!/usr/bin/env node
// raised-run.mjs — one job on the second PC, with its whole process tree at above-normal priority (2026-12-20, owner,
// 1.6.4 item 8).
//
// The owner's words: "pc2 speed. Start each pc2 job with its whole process tree at above-normal priority. Measured on pc2:
// 26.7 s at normal, 19.3 s raised; raising only the first process did not help. Touch no other process."
//
// How: a check that runs on a Windows second PC (evidence.mjs, pre-review.mjs) sends its remote line to this tool there,
// encoded (base64, so no sign of the line is read by the outer shell): `"<node>" "<clone>\.git\sanad-run\raised-run.mjs"
// <encoded line>`. The tool runs the line as cmd.exe would (win-job.mjs spawnLineInJob: the job box, so every process it
// starts ends with it) with SANAD_JOB_PRIORITY=abovenormal: the box raises the command and every process in its own job,
// and no other process. Its exit code is the line's. remote-sync.sh copies this file and the files it imports
// (raisedTools) to <clone>/.git/sanad-run/ on every sync, so the tool there is the one of this Sanad. The proof
// (red-proof.mjs) runs there through its own copy and takes --above-normal instead.
// A line too long for cmd.exe once encoded, or a clone that is not a Windows path, is sent as before (normal priority).
//
// This file is copied to the second PC: it imports only win-job.mjs (and what that imports), never second-pc.mjs or notes.mjs.
//
// Author: Eng. Mohammed Almutairi - Developzone.net
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnLineInJob } from './win-job.mjs';

export const PRIORITY_ENV = 'SANAD_JOB_PRIORITY';
export const ABOVE_NORMAL = 'abovenormal';
// Where the tools go on the second PC, under the clone's own .git folder (never in a work tree; a checkout never sees it).
export const TOOLS_FOLDER = '.git/sanad-run';
// cmd.exe reads at most 8191 characters in a line; a wrapped line longer than this is sent as before.
export const CMD_LINE = 8000;

/** This file and every script it imports, followed through their own imports: the files the second PC needs. */
export function raisedTools(dir = path.dirname(fileURLToPath(import.meta.url))) {
  const list = ['raised-run.mjs'];
  for (let i = 0; i < list.length; i++) {
    const text = fs.readFileSync(path.join(dir, list[i]), 'utf8');
    for (const m of text.matchAll(/^\s*import\b[^;]*?\bfrom\s+['"]\.\/([\w.-]+\.mjs)['"]/gm)) if (!list.includes(m[1])) list.push(m[1]);
  }
  return list;
}

/**
 * The remote line that runs `line` raised on a Windows second PC: `"<node>" "<clone>\.git\sanad-run\raised-run.mjs" <base64>`.
 * `line` unchanged when the clone is not a Windows path, a path holds a sign cmd.exe reads, or the result is too long.
 */
/** The raise tool's path in a Windows clone there, as cmd reads it; '' for any other clone or a path with a shell sign. */
export function raisedTool(project) {
  if (!/^[A-Za-z]:[\\/]/.test(String(project || ''))) return '';
  const tool = `${String(project).replace(/\//g, '\\').replace(/\\+$/, '')}\\${TOOLS_FOLDER.replace(/\//g, '\\')}\\raised-run.mjs`;
  return /["%&|<>^`\r\n]/.test(tool) ? '' : tool;
}

export function raisedLine(line, { node = 'node', project = '' } = {}) {
  const text = String(line || '');
  const tool = raisedTool(project);
  if (!text || !tool) return text;
  const exe = String(node || 'node').replace(/\//g, '\\');
  if (/["%&|<>^`\r\n]/.test(exe)) return text;
  const out = `"${exe}" "${tool}" ${Buffer.from(text, 'utf8').toString('base64')}`;
  return out.length > CMD_LINE ? text : out;
}

/** The line inside a raised line's encoded word, or '' when the word is not plain base64. */
export function lineOf(word) {
  const w = String(word || '');
  return /^[A-Za-z0-9+/]+={0,2}$/.test(w) ? Buffer.from(w, 'base64').toString('utf8') : '';
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase();
if (isMain) {
  const line = lineOf(process.argv[2]);
  if (!line || process.argv.length !== 3) { process.stderr.write('usage: raised-run.mjs <the remote line, base64>\n'); process.exit(2); }
  const child = spawnLineInJob(line, { stdio: 'inherit', windowsHide: true, env: { ...process.env, [PRIORITY_ENV]: ABOVE_NORMAL } });
  child.on('error', (e) => { process.stderr.write(`RAISED: the line could not start (${e.message})\n`); process.exit(127); });
  child.on('exit', (code, signal) => process.exit(code === null ? (signal ? 1 : 1) : code));
}
