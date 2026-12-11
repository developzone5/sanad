#!/usr/bin/env node
// Replay: run the MAIN reader and the BRANCH reader of transcript-scan.js over saved real work and print
// every place where they answer differently. Prints only the summary line when they agree.
//   node replay.mjs <main folder> <branch folder> [options]
//   node replay.mjs run --main <dir> --branch <dir> [--logs <dir>]... [--corpus <dir>] [--state <dir>]
//                       [--max-session-mb N] [--max-seconds N] [--approved <file>]
//   node replay.mjs collect --logs <dir>... --corpus <dir>     (keeps distinct commands and reports, never in a PR)
// <dir> is a Sanad plugin folder with hooks/lib/transcript-scan.js in it: a checkout of main, and the branch's folder.
// --approved <file>: one explained difference per line (a piece of text the difference holds); # starts a comment.
// 2026-12-10 (owner, plugin PR): it compared the installer's base and candidate release trees; it now compares two
// plugin folders. A change to transcript-scan.js runs it before its PR; a difference not explained stops the PR.
// Exit: 0 no difference (or every one approved, or skipped), 2 bad use, 4 a difference not approved, 5 the replay crashed.
// The REPLAY lines are the output contract.
// Level 1: every distinct saved shell command and reviewer report, in one process.
// Level 2: scanTranscript over each whole session, with its own temp state folder (the live cache is untouched).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const SHELL = new Set(['Bash', 'PowerShell']);
const AGENT = new Set(['Agent', 'Task']);
const OLD_START = '2000-01-01T00:00:00.000Z\n';

function parseArgs(argv) {
  const o = { cmd: argv[0], logs: [], main: '', branch: '', corpus: '', state: '', maxMb: 50, maxSeconds: 300, approved: '' };
  let i = 1;
  // The short form: two folders first, then the options.
  if (argv[0] && argv[0] !== 'run' && argv[0] !== 'collect' && !argv[0].startsWith('-')) {
    o.cmd = 'run';
    o.main = argv[0];
    o.branch = argv[1] && !argv[1].startsWith('-') ? argv[1] : '';
    i = o.branch ? 2 : 1;
  }
  for (; i < argv.length; i++) {
    const a = argv[i], v = argv[i + 1];
    if (a === '--logs') { o.logs.push(v); i++; }
    else if (a === '--main') { o.main = v; i++; }
    else if (a === '--branch') { o.branch = v; i++; }
    else if (a === '--corpus') { o.corpus = v; i++; }
    else if (a === '--state') { o.state = v; i++; }
    else if (a === '--max-session-mb') { o.maxMb = Number(v); i++; }
    else if (a === '--max-seconds') { o.maxSeconds = Number(v); i++; }
    else if (a === '--approved') { o.approved = v; i++; }
    else { o.bad = a; }
  }
  return o;
}

function walk(dir, out) {
  let list;
  try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return out; }
  for (const d of list) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) walk(p, out); else if (d.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

function text(c) {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((x) => (x && typeof x.text === 'string' ? x.text : '')).join('\n');
  return '';
}

// Commands and reviewer reports of one session log. A cut or bad line is skipped, never fatal.
function harvest(file, commands, reports) {
  let data;
  try { data = fs.readFileSync(file, 'utf8'); } catch (e) { return; }
  const agentIds = new Set();
  for (const line of data.split('\n')) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch (err) { continue; }
    const content = e && e.message && e.message.content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (!part || typeof part !== 'object') continue;
      if (part.type === 'tool_use') {
        if (SHELL.has(part.name) && part.input && typeof part.input.command === 'string') commands.add(part.input.command);
        if (AGENT.has(part.name) && part.id) agentIds.add(part.id);
      } else if (part.type === 'tool_result' && agentIds.has(part.tool_use_id)) {
        const t = text(part.content);
        if (t.length > 40) reports.add(t);
      }
    }
  }
}

function digest(s) { return crypto.createHash('sha1').update(s).digest('hex'); }

function usage() {
  console.error('usage: replay.mjs <main folder> <branch folder> [--logs <dir>]... [--corpus <dir>] [--approved <file>] | run --main <dir> --branch <dir> [...] | collect --logs <dir>... --corpus <dir>');
  return 2;
}

function collect(o) {
  if (o.bad || !o.corpus || !o.logs.length) return usage();
  const commands = new Set(), reports = new Set();
  for (const d of o.logs) for (const f of walk(d, [])) harvest(f, commands, reports);
  for (const [name, set] of [['commands', commands], ['reports', reports]]) {
    const dir = path.join(o.corpus, name);
    fs.mkdirSync(dir, { recursive: true });
    for (const s of set) { const f = path.join(dir, digest(s) + '.txt'); if (!fs.existsSync(f)) fs.writeFileSync(f, s); }
  }
  console.log('REPLAY: collected ' + commands.size + ' commands and ' + reports.size + ' reports into ' + o.corpus);
  return 0;
}

function readCorpus(dir, name) {
  const d = path.join(dir, name);
  try { return fs.readdirSync(d).map((f) => fs.readFileSync(path.join(d, f), 'utf8')); } catch (e) { return []; }
}

function load(tree) {
  const f = path.join(path.resolve(tree), 'hooks', 'lib', 'transcript-scan.js');
  return fs.existsSync(f) ? require(f) : null;
}

// One answer of a reader for a command or a report, as text. A crash is an answer too.
function answerCommand(r, cmd) {
  try {
    const segs = r.splitSegments(cmd);
    return JSON.stringify({ edits: r.shellEditPaths(cmd), verify: segs.map((s) => !!r.segmentIsVerify(s)) });
  } catch (e) { return 'CRASH: ' + (e && e.message); }
}
function answerReport(r, rep) {
  try { return JSON.stringify(r.reportNotes(rep)); } catch (e) { return 'CRASH: ' + (e && e.message); }
}

// The result fields the stop gate and the push guard read.
const FIELDS = ['lastEdit', 'lastVerify', 'lastVerifyResult', 'lastFailedVerify', 'lastPendingVerify', 'lastReviewerRun', 'lastReviewerResult', 'lastReview', 'lastReviewVerdict', 'lastGate', 'lastGateVerdict', 'turnClaim'];
function pick(res) {
  const o = {};
  for (const k of FIELDS) o[k] = res[k];
  o.openNotes = (res.openReviewNotes || []).map((n) => n.n);
  // Review 2026-12-10 (Codex, note 13): the push guard reads the passing receipts, the stop gate the jobs still open.
  o.passingReceipts = (res.passingReceipts || []).map((r) => [r.toplevel, r.treeBefore, r.treeAfter, r.cwd, r.seq]);
  o.openJobs = (res.openJobs || []).map((j) => [j.id, j.ended, j.file]);   // the file: the stop gate names it (re-check note 13)
  return JSON.stringify(o);
}

function scanWith(reader, file, stateDir) {
  fs.rmSync(stateDir, { recursive: true, force: true });   // a folder inside this run's own private folder
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, 'review-notes-since'), OLD_START);   // else both readers see no notes
  process.env.SANAD_STATE_DIR = stateDir;
  try { return pick(reader.scanTranscript(file)); } catch (e) { return 'CRASH: ' + (e && e.message); }
}

function oneLine(s) { return String(s).replace(/\s+/g, ' ').slice(0, 300); }

function run(o) {
  if (process.env.SANAD_REPLAY === 'none') { console.log('REPLAY: skipped (SANAD_REPLAY=none)'); return 0; }
  if (o.bad || !o.main || !o.branch) return usage();
  const logDirs = o.logs.length ? o.logs : [path.join(os.homedir(), '.claude', 'projects')];
  const commands = new Set(), reports = new Set();
  if (o.corpus) { readCorpus(o.corpus, 'commands').forEach((s) => commands.add(s)); readCorpus(o.corpus, 'reports').forEach((s) => reports.add(s)); }
  const sessions = [];
  for (const d of logDirs) for (const f of walk(d, [])) sessions.push(f);
  if (!commands.size && !reports.size && !sessions.length) { console.log('REPLAY: skipped (no corpus and no logs)'); return 0; }
  o.main = path.resolve(o.main); o.branch = path.resolve(o.branch);
  if (o.main === o.branch) { console.error('replay.mjs: the main folder and the branch folder are the same folder'); return 2; }
  const base = load(o.main), cand = load(o.branch);
  // A folder without a reader is a wrong path, not a pass (2026-12-10: the replay now guards a PR, not an install).
  if (!base) { console.error('replay.mjs: no hooks/lib/transcript-scan.js in the main folder ' + o.main); return 2; }
  if (!cand) { console.error('replay.mjs: no hooks/lib/transcript-scan.js in the branch folder ' + o.branch); return 2; }
  const approved = [];
  if (o.approved) { try { for (const l of fs.readFileSync(o.approved, 'utf8').split('\n')) if (l.trim() && !l.startsWith('#')) approved.push(l.trim()); } catch (e) { /* none */ } }
  const started = Date.now();
  const diffs = [], left = [];
  const add = (kind, label, a, b) => diffs.push('REPLAY DIFF ' + kind + ' ' + label + '\n  main:   ' + oneLine(a) + '\n  branch: ' + oneLine(b));
  for (const f of sessions) harvest(f, commands, reports);
  for (const c of commands) { const a = answerCommand(base, c), b = answerCommand(cand, c); if (a !== b) add('command', JSON.stringify(oneLine(c)), a, b); }
  for (const r of reports) { const a = answerReport(base, r), b = answerReport(cand, r); if (a !== b) add('report', JSON.stringify(oneLine(r).slice(0, 120)), a, b); }
  // Each run gets its own new private folder, so it never deletes a folder the caller already had.
  if (o.state) fs.mkdirSync(path.resolve(o.state), { recursive: true });
  const tmp = fs.mkdtempSync(path.join(o.state ? path.resolve(o.state) : os.tmpdir(), 'sanad-replay-'));
  const saved = process.env.SANAD_STATE_DIR;
  let scanned = 0;
  try {
    for (const f of sessions) {
      let size = 0;
      try { size = fs.statSync(f).size; } catch (e) { continue; }
      if (size > o.maxMb * 1048576) { left.push(f + ' (' + Math.round(size / 1048576) + ' MB over the cap)'); continue; }
      if ((Date.now() - started) / 1000 > o.maxSeconds) { left.push(f + ' (out of time)'); continue; }
      const a = scanWith(base, f, path.join(tmp, 'main')), b = scanWith(cand, f, path.join(tmp, 'branch'));
      scanned++;
      if (a !== b) add('session', f, a, b);
    }
  } finally {
    if (saved === undefined) delete process.env.SANAD_STATE_DIR; else process.env.SANAD_STATE_DIR = saved;
    if (!o.state) fs.rmSync(tmp, { recursive: true, force: true });   // a given --state keeps this run's folder to look at
  }
  let notApproved = 0;
  for (const d of diffs) {
    const ok = approved.some((p) => d.includes(p));
    console.log(d + (ok ? '\n  (approved)' : ''));
    if (!ok) notApproved++;
  }
  for (const l of left) console.log('REPLAY: left out ' + l);
  console.log('REPLAY: ' + commands.size + ' commands, ' + reports.size + ' reports, ' + scanned + ' sessions, ' + diffs.length + ' differences (' + notApproved + ' not approved)');
  // 0 = no difference, or every difference approved; 4 = at least one not approved (the PR stops).
  // Any other code (a Node start failure is 1) is a replay error.
  return notApproved ? 4 : 0;
}

const o = parseArgs(process.argv.slice(2));
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  let code;
  try { code = o.cmd === 'collect' ? collect(o) : o.cmd === 'run' ? run(o) : usage(); }
  catch (e) { console.log('REPLAY: crashed: ' + oneLine(e && e.message)); code = 5; }   // 5 = the replay itself broke
  process.exit(code);
}
