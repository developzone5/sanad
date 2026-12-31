// What the tests share: throwaway repositories in the temp folder, with a local folder as origin, and the hook itself.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const temp = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'sanad2-test-'));
process.env.SANAD_STATE = path.join(temp, 'state');
process.env.GIT_CONFIG_GLOBAL = path.join(temp, 'gitconfig');
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.SANAD_SSH = '["no-ssh-in-tests"]'; // no test reaches a real second PC
for (const name of ['CLAUDE_PID', 'CLAUDE_CODE_SESSION_ID', 'SANAD_BASE', 'SANAD_THERE', 'SANAD_LESS', 'GIT_CONFIG_COUNT']) delete process.env[name]; // a check on the second PC sets them for its own run, not for these repositories
process.env.SANAD_ROOM ='{"there":{"free":20,"load":0}}'; // and no test depends on how full this one is
fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, '[user]\n\tname = Dev\n\temail = dev@example.com\n[init]\n\tdefaultBranch = main\n[core]\n\tautocrlf = false\n[maintenance]\n\tauto = false\n[receive]\n\tautogc = false\n'); // no git tidies up in the background while a test copies its repository
process.on('exit', () => { try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 }); } catch { /* the system clears its temp folder */ } });

const lib = await import('../scripts/lib.mjs');

export const sh = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
export function write(dir, name, text) { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), text); }
export const commit = (dir, name, text) => { write(dir, name, text); sh(dir, 'add', name); sh(dir, 'commit', '-qm', 'fix: ' + path.basename(name)); };
/** The code of the small projects in the tests, and the first lines of a test for it. */
export const LATE = 'export const late = (d) => {\n  if (d === null) return false;\n  return d > 10;\n};\n';
export const LATE_TEST = "import test from 'node:test';\nimport assert from 'node:assert';\nimport { late } from '../late.js';\n";
/** The small project itself. */
export const PROJECT = { 'package.json': '{"type":"module","scripts":{"test":"node --test"}}', 'late.js': LATE, 'tests/late.test.js': LATE_TEST + "test('the 11th is late', () => assert.equal(late(11), true));\n" };
/** Commits the change that most tests make: late after another day. */
export const lateAfter = (dir, day) => commit(dir, 'late.js', LATE.replace('10', day));

let count = 0;
const made = new Map();
/** A repository on the branch fix/a, cut from main, with a bare folder as origin. The same wish is copied, not made again. */
export function newRepo(wish = {}) {
  const key = JSON.stringify(wish), dir = path.join(temp, 'repo' + ++count);
  if (!made.has(key)) made.set(key, makeRepo(path.join(temp, 'made' + count), wish));
  const from = made.get(key), config = path.join(dir, '.git', 'config');
  fs.cpSync(from, dir, { recursive: true }); fs.cpSync(from + '-origin.git', dir + '-origin.git', { recursive: true });
  fs.writeFileSync(config, fs.readFileSync(config, 'utf8').replaceAll(path.basename(from), path.basename(dir)));
  return dir;
}
function makeRepo(dir, { branches = [], commit = false, files = {} }) {
  const origin = dir + '-origin.git';
  fs.mkdirSync(dir);
  sh(temp, 'init', '-q', '--bare', origin); sh(dir, 'init', '-q'); sh(dir, 'remote', 'add', 'origin', origin);
  write(dir, 'a.js', 'one\n');
  for (const [name, text] of Object.entries(files)) write(dir, name, text);
  sh(dir, 'add', '.'); sh(dir, 'commit', '-qm', 'start');
  for (const b of branches) sh(dir, 'branch', b);
  sh(dir, 'push', '-q', 'origin', 'main', ...branches);
  sh(dir, 'switch', '-qc', 'fix/a');
  if (commit) { write(dir, 'a.js', 'two\n'); sh(dir, 'commit', '-qam', 'fix: two'); }
  return dir;
}

/** Writes a passed check and a finished review for HEAD, as the tools do. */
export function passed(dir, { note, accept } = {}) {
  const tree = lib.treeOf(dir), at = Date.now();
  lib.writeJson(lib.checkFile(dir, tree), { ok: true, at });
  lib.writeJson(lib.reviewFile(dir), { at, waiting: [], reads: [{ who: 'one', tree, at }], notes: note ? [{ id: 1, text: note, at }] : [] });
  if (accept) lib.writeJson(lib.acceptFile(dir, tree), { 1: { what: lib.openPoints(dir)[0].what, words: accept } });
}
/** Says that this branch has a plan, and that its hand-over is done. */
export const planned = (dir, more) => lib.writeJson(lib.gateFile(dir), { done: true, ...more });
export function said(dir, entries) { const f = path.join(temp, 'talk' + ++count + '.jsonl'); fs.writeFileSync(f, entries.map((e) => JSON.stringify(e)).join('\n')); return f; }

/** Runs a script of Sanad and gives { code, out }. */
export const run = (file, args, { cwd, input = '', env = {} } = {}) => new Promise((done) => {
  const child = spawn(process.execPath, [path.join(root, file), ...args], { cwd, env: { ...process.env, ...env }, windowsHide: true });
  let out = '';
  child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  child.on('close', (code) => done({ code, out }));
  child.stdin.end(input);
});

/** Waits for a script, and compares what it says, and its exit code when one is given. */
export const says = async (ran, wanted, code) => { const r = await ran; assert.match(r.out, wanted); assert.equal(r.code, code ?? r.code, r.out); return r.out; };

let busy = 0; const queue = [];
/** The hook's answer to one command: { kind: 'none' | 'ask' | 'deny', text }. Eight at a time. */
export async function guard(command, how = {}, again = true) {
  const { cwd, tool = 'Bash', transcript = '', more } = how;
  if (busy >= 8) await new Promise((go) => queue.push(go));
  busy++;
  const { out } = await run('hooks/guard.mjs', [], { cwd, input: JSON.stringify({ tool_name: tool, tool_input: { command, ...more }, cwd, transcript_path: transcript }) });
  busy--; queue.shift()?.();
  if (!out) return { kind: 'none', text: '' };
  const { hookSpecificOutput: answer = {}, systemMessage = '' } = JSON.parse(out);
  const text = answer.permissionDecisionReason ?? systemMessage;
  // A git that hangs on a loaded machine: the guard refuses after 40 s and says to try again. Once, and the log shows which git it was.
  if (again && /the guard could not finish \(git \S+ ETIMEDOUT\)/.test(text)) { console.log(text); return guard(command, how, false); }
  return { kind: answer.permissionDecision ?? 'none', text };
}

// For the tests of one commit in a pull request:

export const id = (dir, name = 'HEAD') => sh(dir, 'rev-parse', name);
export const send = (dir, ...refs) => sh(dir, 'push', '-q', 'origin', ...refs);
export const amend = (dir, title = 'better') => sh(dir, 'commit', '-qa', '--amend', '-m', title);
/** Puts the files as they are into one commit on this base. */
export const oneOn = (dir, base) => { sh(dir, 'reset', '-q', '--soft', base); sh(dir, 'commit', '-qm', 'all in one'); };

/** Asks the hook, and compares the answer. */
export const hookSays = async (dir, command, kind, wanted) => {
  const got = await guard(command, { cwd: dir });
  assert.equal(got.kind, kind, command + '\n' + got.text);
  assert.match(got.text, wanted);
};
/** The plain push of the current branch, with a passed check and a finished review. */
export const plain = (dir, kind, wanted) => { passed(dir); return hookSays(dir, 'git push -u origin ' + sh(dir, 'branch', '--show-current'), kind, wanted); };
/** The one push that replaces a commit: the one that this clone knows on origin, or another. */
export const form = (dir, old, branch = sh(dir, 'branch', '--show-current')) => `git push --force-with-lease=${branch}:${old ?? id(dir, 'origin/' + branch)} origin ${branch}`;
export const lease = (dir, kind, wanted, ...more) => { passed(dir); return hookSays(dir, form(dir, ...more), kind, wanted); };
export const point = (dir, name) => lib.openPoints(dir).find((p) => p.id === name);
/** The command that the guard itself names, as the words for git. */
export const named = (how, command) => new RegExp(`git (${command} [^.,;]+)`).exec(how)[1].split(' ');
