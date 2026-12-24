#!/usr/bin/env node
// bound-run.mjs — one check on the second PC in ONE connection: the tree there before, the run, the tree there after.
//
// 2026-12-22 (owner, 1.6.5 addition): "Fewer connections per run on the second PC. … evidence.mjs reads the tree before,
// runs, and reads the tree after in as few connections as possible. Every check stays: same tree before and after, clean
// folder … the exit code of the command itself. A lost connection is never a pass." Before, evidence.mjs opened one
// connection each for the tree before, the look for the raise tool, the look for bash, the run and the tree after.
//
// Two ends in one file:
//   - there (this script as the program, copied to <clone>/.git/sanad-run/ by remote-sync.sh, beside raised-run.mjs): reads
//     one request line on its input ({ nonce, folder, line }, base64), looks at the folder and answers BEFORE. It starts the
//     line only after a second input line, "<nonce> GO"; an input that ends first (the other PC gave up, or refused the
//     tree) ends this script with nothing started. The line runs as raised-run.mjs runs it (the job box, above-normal
//     priority), so every process it started has ended before the look at the tree after.
//   - here (openBound, used by evidence.mjs): opens the connection, reads the answers, and hands over the run's own output.
//
// The answers are lines "<nonce> BEFORE|END|AFTER <base64 JSON>" on the standard output. The nonce is random, made for this
// run, and goes over the script's input only: the command's words, environment and command line never hold it, so nothing
// the command prints can stand for an answer. Each answer must come once, whole and in this order, with nothing of the
// command after END; any other stream is not complete, and evidence.mjs then never passes the run. The answers are taken out
// of the output, so the run's log holds the command's own output only, as before.
//
// The remote line itself holds quoted paths, the check of this script's own files (raised-run.mjs checkedStart) and no other
// word of the run, so nothing is left for cmd.exe to read wrongly: the folder and the command go over the input. A clone that
// is not a Windows path, or a path with a sign cmd.exe reads, gets no such line (boundLine ''), and evidence.mjs reads the
// trees in connections of their own, as before; so does a clone where this script is not there, or is another file (NO_TOOL).
//
// This file is copied to the second PC: it imports only files of raised-run.mjs raisedTools().
//
// Author: Eng. Mohammed Almutairi - Developzone.net
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { answerHelp } from './help.mjs';
import { isMain } from './is-main.mjs';
import { bashFirst } from './git-bash.mjs';
import { builtBox, spawnInJob, spawnLineInJob } from './win-job.mjs';
import { ABOVE_NORMAL, PRIORITY_ENV, checkedStart, raisedTool } from './raised-run.mjs';

answerHelp(import.meta.url, `bound-run.mjs — one check on the second PC in one connection: the tree before, the run, the tree after.
Usage: node bound-run.mjs   (its request comes on its input; evidence.mjs sends it)
You never run it by hand: evidence.mjs starts it there for a check whose spec is an ssh line. With no request it ends with exit 2.
Example: node {script}`);

export const NO_TOOL = 'SANAD-NO-BOUND-RUN';
const ORDER = ['BEFORE', 'END', 'AFTER'];
const TREE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const pack = (value) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64');
const unpack = (word) => JSON.parse(Buffer.from(word, 'base64').toString('utf8'));

/** The code a folder holds: { tree, dirty } (dirty: changed files, then new ones, one a line) or { error }. */
export function lookAt(folder) {
  const run = (args, more = {}) => execFileSync('git', ['-c', 'core.fsmonitor=false', ...args], { cwd: folder, encoding: 'utf8', windowsHide: true, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'], ...more });
  const git = (...args) => run(args);
  try {
    const tree = git('rev-parse', 'HEAD^{tree}').trim();
    if (!TREE.test(tree)) return { error: 'git named no tree' };
    let changed = git('diff', 'HEAD', '--name-status', '--no-renames');
    // 2026-12-22 (review of 1.6.5): git leaves a file marked assume-unchanged or skip-worktree out of that list, whatever it
    // holds. With such a mark there, every file is read again through a new index, which holds none.
    if (/^(?:[a-z]|S) /m.test(run(['ls-files', '-v'], { maxBuffer: 256 * 1024 * 1024 }))) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-look-'));
      try {
        const env = { ...process.env, GIT_INDEX_FILE: path.join(dir, 'index') };
        run(['read-tree', 'HEAD'], { env });
        changed += run(['diff', 'HEAD', '--name-status', '--no-renames'], { env });
      } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    }
    const dirty = [...new Set((changed + git('ls-files', '--others', '--exclude-standard', '-t')).split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean))].join('\n');
    return { tree, dirty };
  } catch (e) { return { error: String((e && (e.code || e.status)) || 'git failed') }; }
}

// ---- there ----

function sayLine(text) {
  const out = Buffer.from(text + '\n', 'utf8');
  for (let at = 0; at < out.length;) {
    try { at += fs.writeSync(1, out, at, out.length - at); } catch (error) { if (error.code !== 'EAGAIN') throw error; }
  }
}

async function runThere() {
  const input = readline.createInterface({ input: process.stdin }), lines = input[Symbol.asyncIterator]();
  let ask = null;
  try { ask = unpack(String((await lines.next()).value || '')); } catch { ask = null; }
  if (!ask || !/^[0-9a-f]{48}$/.test(String(ask.nonce)) || !ask.folder || !ask.line) { process.stderr.write('usage: bound-run.mjs, with its request on its input (evidence.mjs)\n'); return 2; }
  const say = (name, value) => sayLine(`${ask.nonce} ${name} ${pack(value)}`);
  // A line that names bash needs Git's own bash there (git-bash.mjs); with none, nothing starts and the answer says so.
  let bash = '';
  try { bashFirst({ line: ask.line }); } catch (e) { bash = e.message; }
  say('BEFORE', { ...lookAt(ask.folder), ...(bash ? { bash } : {}) });
  const go = (await lines.next()).value;
  if (go !== `${ask.nonce} GO`) return 3;
  input.close(); process.stdin.destroy();
  const code = await new Promise((resolve) => {
    const child = spawnLineInJob(ask.line, { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true, env: { ...process.env, [PRIORITY_ENV]: ABOVE_NORMAL } });
    child.once('error', (e) => { process.stderr.write(`RAISED: the line could not start (${e.message})\n`); resolve(127); });
    child.once('exit', (c) => resolve(c === null ? 1 : c));
  });
  say('END', { code });
  // Windows ends the box's other processes as the box closes, just before this: they get a moment to be gone.
  await new Promise((r) => setTimeout(r, 200));
  say('AFTER', lookAt(ask.folder));
  return code;
}

// ---- here ----

/**
 * The remote line that starts this script in the clone there, or '' when it cannot be sent for sure (the header). 2026-12-22
 * (review of 1.6.5): only when it and its imports there are this Sanad's own files (checkedStart); else it answers NO_TOOL.
 */
export function boundLine({ node = 'node', project = '' } = {}) {
  const tool = raisedTool(project).replace(/raised-run\.mjs$/, 'bound-run.mjs'), start = checkedStart({ node, project, name: 'bound-run.mjs', other: NO_TOOL });
  return start ? `if exist "${tool}" (${start}) else echo ${NO_TOOL}` : '';
}

/**
 * Takes the answers of one run out of its output. push(text) returns the text that is the command's own; end() the rest.
 * `seen`: the answers so far, by name; `broken`: an answer that is not whole, came twice or out of order, or output after END.
 */
export function answersIn(nonce, onAnswer = () => {}) {
  const seen = {};
  let held = '', count = 0, broken = false;
  const own = (text) => { if (text && seen.END) broken = true; return text; };
  return {
    seen,
    get broken() { return broken; },
    push(text) {
      held += text;
      let out = '';
      for (;;) {
        const at = held.indexOf(nonce);
        if (at < 0) {
          // The last line may hold the first half of an answer: that much waits for the next piece.
          const wait = Math.min(nonce.length - 1, held.length - (held.lastIndexOf('\n') + 1));
          out += own(held.slice(0, held.length - wait));
          held = held.slice(held.length - wait);
          return out;
        }
        out += own(held.slice(0, at));
        held = held.slice(at);
        const end = held.indexOf('\n');
        if (end < 0) return out;
        const m = /^ (BEFORE|END|AFTER) ([A-Za-z0-9+/]+={0,2})\r?$/.exec(held.slice(nonce.length, end));
        held = held.slice(end + 1);
        let value = null;
        try { value = m && m[1] === ORDER[count] ? unpack(m[2]) : null; } catch { value = null; }
        if (!value || typeof value !== 'object') { broken = true; continue; }
        count++;
        seen[m[1]] = value;
        onAnswer(m[1], value);
      }
    },
    end() {
      const rest = held;
      held = '';
      if (rest.includes(nonce)) { broken = true; return ''; }
      return own(rest);
    },
  };
}

const later = (ms) => { let timer; const wait = new Promise((r) => { timer = setTimeout(() => r('late'), ms); }); return { wait, clear: () => clearTimeout(timer) }; };

/**
 * Opens the one connection and reads the tree before; nothing is started there yet. `ssh` and `head`: the program and its
 * words up to the host; `stop(child)`: stops the program here. Resolves:
 *   - null: this script is not there, or gave no answer of its own: nothing was started, the caller goes on as before;
 *   - { child, before, ended, go, close }: `before` is lookAt's answer there (with `bash`: why bash cannot run there);
 *     go({ out, err, end }) starts the line and hands over its output, `end` called once when the line has ended there;
 *     `ended` resolves to { code, signal, error, after, why }: `after` is the tree after, only from a complete answer that
 *     agrees with the program's own exit code, else null and `why`; close() ends the connection with nothing started.
 * Throws when the second PC gave no answer (ssh could not start, ended 255, or `limitMs` passed), with nothing started.
 */
export async function openBound({ ssh, head, node, project, folder, line, cwd, stop, limitMs = 30000, own = {} }) {
  const start = boundLine({ node, project });
  // PowerShell's box (win-job.mjs, a PC where the box cannot be built) reads the input itself: that PC goes on as before.
  if (!start || (process.platform === 'win32' && !builtBox().file)) return null;
  const nonce = randomBytes(24).toString('hex');
  const child = spawnInJob([ssh, ...head, start], { cwd, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], ...own });
  let to = null, early = { out: '', err: '' }, answered = () => {}, unasked = false;
  const hand = (name, text) => { if (!text) return; if (to) to[name](text); else early[name] += text; };
  const first = new Promise((r) => { answered = r; });
  // An END before the GO is no answer to it.
  const answers = answersIn(nonce, (name) => { if (name === 'BEFORE') answered('before'); else if (!to) unasked = true; else if (name === 'END') to.end(); });
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', (text) => hand('out', answers.push(text)));
  child.stderr.on('data', (text) => hand('err', text));
  child.stdin.on('error', () => { /* the connection ended: `ended` says so */ });
  const ended = new Promise((resolve) => {
    const done = (code, signal, error) => {
      hand('out', answers.end());
      const { END: end, AFTER: after } = answers.seen;
      const whole = !answers.broken && !unasked && end && Number.isInteger(end.code) && after && TREE.test(String(after.tree)) && typeof after.dirty === 'string';
      // 2026-12-22 (review of 1.6.5): any other code than the check's own is a lost connection (ssh's 255 after the last answer), not
      // only one of the two being 0: such a run is no plain failure that a later rerun may retire. ssh can hand on the low 8 bits.
      const same = Number.isInteger(code) && (end?.code === 0) === (code === 0) && ((end?.code >>> 0) === (code >>> 0) || (end?.code & 0xff) === code);
      const why = !whole ? 'its answer after the check is not complete' : !same ? `the check ended with ${end.code} there and the connection with ${code}` : '';
      resolve({ code, signal, error, after: why ? null : after, why });
    };
    child.once('error', (e) => done(null, null, e));
    child.once('close', (code, signal) => done(code, signal, null));
  });
  const close = async () => {
    child.stdin.end();
    const limit = later(5000);
    if (await Promise.race([ended, limit.wait]) === 'late') { await stop(child); child.stdout.destroy(); child.stderr.destroy(); child.unref(); }
    limit.clear();
  };
  child.stdin.write(pack({ nonce, folder, line }) + '\n');
  const limit = later(limitMs);
  const got = await Promise.race([first, ended, limit.wait]);
  limit.clear();
  if (got !== 'before') {
    if (got === 'late') { await close(); throw new Error('no answer in time'); }
    if (got.error || got.code === null || got.code === 255) throw got.error || new Error('no answer');
    return null;
  }
  return {
    child, ended, close, before: answers.seen.BEFORE,
    go(handlers) {
      to = handlers;
      for (const name of ['out', 'err']) if (early[name]) handlers[name](early[name]);
      early = { out: '', err: '' };
      child.stdin.end(`${nonce} GO\n`);
    },
  };
}

if (isMain(import.meta.url)) process.exitCode = await runThere();
