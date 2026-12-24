#!/usr/bin/env node
// raised-run.mjs — one job on the second PC, with its whole process tree at above-normal priority (2026-12-20, owner,
// 1.6.4 item 8).
//
// The owner's words: "pc2 speed. Start each pc2 job with its whole process tree at above-normal priority. Measured on pc2:
// 26.7 s at normal, 19.3 s raised; raising only the first process did not help. Touch no other process."
//
// How: a check that runs on a Windows second PC (evidence.mjs, pre-review.mjs) sends its remote line to this tool there,
// encoded (base64, so no sign of the line is read by the outer shell), after a check that the tool there is this Sanad's own
// file (checkedStart below). The tool runs the line as cmd.exe would (win-job.mjs spawnLineInJob: the job box, so every process it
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
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnLineInJob } from './win-job.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs, copied there with this file).
answerHelp(import.meta.url, `raised-run.mjs — one job on the second PC, with its whole process tree at above-normal priority.
Usage: node raised-run.mjs <the remote line, base64>
evidence.mjs and pre-review.mjs send their remote line here, encoded; the line runs as cmd.exe would, in a job box. Its exit code is the line's.
Example: node {script} bnBtIHRlc3Q=`);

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

/** The raise tool's path in a Windows clone there, as cmd reads it; '' for any other clone or a path with a shell sign. */
export function raisedTool(project) {
  if (!/^[A-Za-z]:[\\/]/.test(String(project || ''))) return '';
  const tool = `${String(project).replace(/\//g, '\\').replace(/\\+$/, '')}\\${TOOLS_FOLDER.replace(/\//g, '\\')}\\raised-run.mjs`;
  return /["%&|<>^`\r\n]/.test(tool) ? '' : tool;
}

// 2026-12-22 (review of 1.6.5): a package install there replaced a run tool in the clone, the copy step had looked at it before
// that install, and the tool in its place could say "passed". The command that starts a run tool now carries the sum of this
// Sanad's own files, and the same process there reads them, compares, and only then loads the tool; else it ends with exit 97,
// so nothing passes. In CHECK stands no sign that cmd.exe reads inside quotes.
const CHECK = "const f=require('fs'),p=require('path'),c=require('crypto'),[d,l,s,n,o,...a]=process.argv.slice(1);let t='';"
  + "try{const h=c.createHash('sha256');for(const x of l.split(','))h.update(c.createHash('sha256').update(f.readFileSync(p.join(d,x))).digest());t=h.digest('hex')}catch{}"
  + "if(t!==s){console.log(o);process.exitCode=97}else if(n==='-')console.log('RAISE');else{const m=p.join(d,n);process.argv=[process.argv[0],m,...a];import(require('url').pathToFileURL(m).href)}";
const NOT_OURS = 'NOT STARTED: the raise tool there is not the file this Sanad sent. Run remote-sync.sh, then this check again.';

/**
 * The remote words that start `name` from the clone's run tools (its arguments may follow them), or only print RAISE for `name`
 * '-'. A tool there that is not this Sanad's, byte for byte, is never loaded: the words then print `other`. '' when they
 * cannot be sent.
 */
export function checkedStart({ node = 'node', project = '', name = '-', other = NOT_OURS } = {}) {
  const tool = raisedTool(project), exe = String(node || 'node').replace(/\//g, '\\');
  if (!tool || /["%&|<>^`\r\n]/.test(exe)) return '';
  const dir = path.dirname(fileURLToPath(import.meta.url)), files = [...raisedTools(dir), ...(name === '-' ? [] : [name])];
  const sum = createHash('sha256');
  for (const f of files) sum.update(createHash('sha256').update(fs.readFileSync(path.join(dir, f))).digest());
  return `"${exe}" -e "${CHECK}" "${tool.replace(/\\raised-run\.mjs$/, '')}" ${files.join(',')} ${sum.digest('hex')} ${name} "${other}"`;
}

/**
 * The remote line that runs `line` raised on a Windows second PC: the raise tool, checked and started (checkedStart), then
 * `line` in base64. `line` unchanged when the clone is not a Windows path, a path holds a sign cmd.exe reads, or the result is
 * too long.
 */
export function raisedLine(line, { node = 'node', project = '' } = {}) {
  const text = String(line || '');
  const start = text ? checkedStart({ node, project, name: 'raised-run.mjs' }) : '';
  if (!start) return text;
  const out = `${start} ${Buffer.from(text, 'utf8').toString('base64')}`;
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
