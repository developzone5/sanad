#!/usr/bin/env node
/*
 * check-lock-guard.js — PreToolUse hook (Edit, Write, MultiEdit, NotebookEdit, Bash, PowerShell).
 *
 * A source-bound evidence check (skills/gate/scripts/evidence.mjs) records the
 * repository tree before and after it runs. Any change inside that repository
 * meanwhile voids the whole run (2026-11-05: a full suite was lost twice to an
 * edit made while it ran). evidence.mjs holds a lock file while it runs; this
 * hook refuses an edit that would change a locked repository's tree: a file
 * edit to a path git does not ignore, or a shell command that writes or deletes
 * such a file there, runs a git content change (switch, merge, stash), runs a
 * formatter, or regenerates files (package add, migrations add).
 *
 * A lock whose process is gone or whose deadline has passed is stale: it is
 * removed and never blocks. So is a lock its holder has not touched for 15
 * seconds (lib/heartbeat.cjs: the holder touches it every 3 seconds).
 * No live lock → the hook exits at once. Sanad switched off by the owner
 * (lib/sanad-off.cjs) → the hook allows everything and starts no timer.
 * Deterministic, no LLM. Fail-OPEN: any error → allow.
 *
 * Author: Eng. Mohammed Almutairi - Developzone.net
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

function allow() { process.exit(0); }
function deny(reason) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
  }));
  process.exit(0);
}

let input = {};
try {
  let s = fs.readFileSync(0, 'utf8');
  if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
  input = JSON.parse(s.trim() || '{}');
} catch (e) { allow(); }

// Review (PR 1): the records of the owner's typed words are written only by Sanad from those words: sanad-off.json (the
// switch hook, lib/sanad-off.cjs) and second-pc.json (`sanad.mjs remote --words`, which checks the words in the session
// log). A tool call that writes one (the Edit or Write tool, or a shell command that names it and is not a plain read)
// is refused, Sanad on or off, so text the model read can never switch Sanad off or turn the second PC on.
const OWNER_RECORD = /(?:^|[\\/\s'"`=])(sanad-off|second-pc)\.json\b/i;
// 2026-12-12 (Codex review PR 109 F11): a read-only search (grep, rg, git grep/log/show/diff, Select-String) that names a
// record reads it; it passes silently. A search option that runs a program or writes a file (rg --pre, git grep -O,
// git diff --output) is no plain read.
const PLAIN_READ = /^\s*(?:(?:cat|type|head|tail|less|more|ls|dir|stat|wc|jq|grep|egrep|fgrep|rg|findstr|get-content|gc|get-item|gi|test-path|select-string|sls)\b|git\s+(?:grep|log|show|diff|blame|ls-files|status)\b)[^>|;&\n\r`]*$/i;
const RUNS_PROGRAM = /\$\(|(?:^|\s)-O|--(?:pre|output|open-files-in-pager|ext-diff)\b/;
// An error stream sent nowhere (2>/dev/null, 2>$null, 2>nul, 2>&1) writes no file.
const QUIET_ERRORS = /\s2>\s*(?:&1|\/dev\/null|\$null|nul)(?=\s|$)/gi;
// 2026-12-12 (Codex review PR 109 F5): the switch hook trusts input.prompt because the host feeds it only the owner's
// typed prompt. A tool call that runs it (`node hooks/sanad-switch.js < prompt.json`) or calls its writer
// (`require('./hooks/lib/sanad-off.cjs').record(...)`) would hand it words the owner never typed. Such a run is refused;
// naming the files to read, diff or commit them is fine.
const SWITCH_WRITER = /sanad-switch(?:\.js)?(?![\w.-])|sanad-off(?:\.cjs)?(?![\w.-])/i;
const RUNS_CODE = /(?:^|[\s&(])(?:node|nodejs|bun|deno|npx)(?:\.exe)?(?![\w.-])|\b(?:require|import)\s*\(\s*['"`]|^\s*['"]?\S*sanad-switch(?:\.js)?['"]?(?:\s|$)/i;
/** The command's segments: newlines, `;`, `&&`, `||`, `|` and `&` each end one (2026-12-12, Codex review PR 109 F6: one
 *  read on the first line made the whole command a read, a copy over the record on the next line included). */
const segments = (cmd) => cmd.replace(QUIET_ERRORS, ' ').split(/\r?\n|\r|;|&&|\|\||\||&/).filter((s) => s.trim());
/** Whether `file` is the real record: the switch's record in Sanad's state folder, or a second-pc.json in a task's notes
 *  folder (it holds task.json; a folder that does not exist yet may become one). 2026-12-12 (Codex review PR 109 F12):
 *  the file name alone refused an unrelated fixture of the same name. */
function ownerRecordFile(file) {
  const base = path.basename(file).toLowerCase();
  // The folder's real path (links resolved, case-blind on Windows) and the file name.
  const key = (p) => {
    let r = path.resolve(p);
    try { r = path.join(fs.realpathSync.native(path.dirname(r)), path.basename(r)); } catch (e) { /* the path as given */ }
    r = r.replace(/\\/g, '/');
    return process.platform === 'win32' ? r.toLowerCase() : r;
  };
  if (base === 'sanad-off.json') {
    const homes = [path.join(os.homedir(), '.claude', 'state', 'sanad-off.json')];
    try { homes.push(require('./lib/sanad-off.cjs').stateFile(process.env)); } catch (e) { /* the default folder still counts */ }
    return homes.some((h) => key(h) === key(file));
  }
  if (base === 'second-pc.json') {
    const dir = path.dirname(file);
    return !fs.existsSync(dir) || fs.existsSync(path.join(dir, 'task.json'));
  }
  return false;
}
{
  const ti = input.tool_input || {};
  const target = String(ti.file_path || ti.notebook_path || '');
  const said = (name) => `${name} is written only by Sanad from the owner's own typed words ("do not use Sanad", "use the second PC for this task"); a tool never writes it. Reading it with cat or Get-Content is fine.`;
  if (/^(?:Edit|Write|MultiEdit|NotebookEdit)$/.test(String(input.tool_name || '')) && target
    && ownerRecordFile(path.resolve(input.cwd ? String(input.cwd) : process.cwd(), target)))
    deny(said(path.basename(target)));
  if (/^(?:Bash|PowerShell)$/.test(String(input.tool_name || ''))) {
    const cmd = String(ti.command || '');
    for (const seg of segments(cmd)) {
      const hit = OWNER_RECORD.exec(seg);
      if (hit && (!PLAIN_READ.test(seg) || RUNS_PROGRAM.test(seg))) deny(said(hit[1] + '.json'));
      if (SWITCH_WRITER.test(seg) && RUNS_CODE.test(seg))
        deny('The switch "do not use Sanad" is saved only from the prompt the owner types; a tool never runs sanad-switch.js or sanad-off.cjs to save it. Reading or diffing those files is fine.');
    }
  }
}

// 2026-12-11 (owner, PR 1 item 2): "do not use Sanad" (for this session or this project) turns this guard off, and the
// task timer with it. Only the push guard stays on. The switch is read from the owner's own typed words (sanad-off.cjs).
try {
  if (require('./lib/sanad-off.cjs').isOff({ session_id: input.session_id, cwd: input.cwd || process.cwd() }).off) allow();
} catch (e) { /* no switch to read: the guard runs */ }

// The first tool call after a stop ends the task timer's idle wait (lib/timer-idle.cjs).
try { require('./lib/timer-idle.cjs').resume(input); } catch (e) { /* the timer never blocks a tool call */ }
// A code edit while no task timer runs starts one (lib/timer-idle.cjs autoStart, 2026-11-11).
try { require('./lib/timer-idle.cjs').autoStart(input); } catch (e) { /* the timer never blocks a tool call */ }
// A new stage of the task (code, proof, checks, tests, review) marks itself (lib/timer-idle.cjs autoStage).
try { require('./lib/timer-idle.cjs').autoStage(input); } catch (e) { /* the timer never blocks a tool call */ }

// Same folder as checkLockDir() in evidence.mjs.
const LOCK_DIR = process.env.SANAD_CHECK_LOCK_DIR || path.join(os.homedir(), '.claude', 'state', 'check-locks');

// 2026-12-11 (owner, PR 1 item 10): "replace the process start-time lookup (PowerShell, /proc, ps) with a heartbeat. The
// process that holds a lock touches the lock file every few seconds; a lock not touched for 15 seconds is dead. One way on
// all three systems." A lock is alive while its process id is taken and its file was touched in the last 15 s
// (lib/heartbeat.cjs). The look is cheap on every system, so every lock is judged here, before any refusal. A missing
// helper keeps the id check alone.
let alive = (file, pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
try { alive = require('./lib/heartbeat.cjs').alive; } catch (e) { /* the id check alone */ }

function liveLocks() {
  let names;
  try { names = fs.readdirSync(LOCK_DIR).filter((n) => n.endsWith('.json')); } catch (e) { return []; }
  const now = Date.now();
  const out = [];
  for (const name of names) {
    const file = path.join(LOCK_DIR, name);
    let lock;
    try { lock = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { continue; } // being written: skip, never delete
    if (!lock || typeof lock.toplevel !== 'string' || !Number.isInteger(lock.pid) || !(Date.parse(lock.expiresAt) > now) || !alive(file, lock.pid)) {
      try { fs.rmSync(file, { force: true }); } catch (e) { /* the next run retries */ }
      continue;
    }
    out.push({ ...lock, file });
  }
  return out;
}

const locks = liveLocks();
if (!locks.length) allow();

const tool = String(input.tool_name || '');
const toolInput = input.tool_input || {};
const cwd = input.cwd ? path.resolve(String(input.cwd)) : process.cwd();

// Compare paths by their real location, case-blind on Windows.
function real(p) {
  let r = path.resolve(p);
  try { r = fs.realpathSync.native(r); } catch (e) {
    try { r = path.join(fs.realpathSync.native(path.dirname(r)), path.basename(r)); } catch (e2) { /* keep the resolved path */ }
  }
  r = r.replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? r.toLowerCase() : r;
}
function inside(p, top) { const a = real(p), t = real(top); return a === t || a.startsWith(t + '/'); }

// Ignored paths are outside the tree the check records (it stages with `git add -A`).
function ignored(top, p) {
  try {
    execFileSync('git', ['-C', top, 'check-ignore', '-q', '--', p], { stdio: 'ignore', timeout: 5000, windowsHide: true });
    return true;
  } catch (e) { return false; } // exit 1 = not ignored; an error counts as not ignored
}

const targets = [];
if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(tool)) {
  const p = toolInput.file_path || toolInput.notebook_path;
  if (p) targets.push({ path: path.resolve(cwd, String(p)), shown: String(p) });
} else if (tool === 'Bash' || tool === 'PowerShell') {
  let scan, shell;
  try { scan = require(path.join(__dirname, 'lib', 'transcript-scan.js')); shell = require(path.join(__dirname, 'lib', 'shell-command.cjs')); } catch (e) { allow(); }
  const command = String(toolInput.command || '');
  const opts = { tool, home: os.homedir(), tmp: os.tmpdir() };
  for (const p of scan.shellEditPaths(command)) {
    if (p === '<git>' || p === '<generated>') {
      // A git content change or generated files land in the folder each segment runs in.
      const dirs = new Set([cwd]);
      try { for (const rec of shell.parseCommand(command, { cwd, ...opts })) { const d = (rec.git && rec.git.cwd) || rec.cwd; if (d) dirs.add(d); } } catch (e) { /* the session folder still counts */ }
      for (const d of dirs) targets.push({ path: d, shown: p === '<git>' ? 'a git content change in ' + d : 'generated files in ' + d, folder: true });
      continue;
    }
    const resolved = shell.shellPath(p, cwd, opts);
    if (resolved) targets.push({ path: resolved, shown: p });
  }
  // Any other file the command writes or deletes is in the recorded tree too, unless git ignores it
  // (2026-11-12, audit H14: a note or a spec written during a suite voided the run only at its end).
  try { for (const t of scan.shellWriteTargets(command, { cwd, ...opts })) if (!targets.some((x) => x.path === t.path)) targets.push(t); } catch (e) { /* the targets above still count */ }
}

for (const target of targets) {
  for (const lock of locks) {
    if (!inside(target.path, lock.toplevel)) continue;
    if (!target.folder && ignored(lock.toplevel, target.path)) continue;
    deny('A source-bound check is running on ' + lock.toplevel + ' (started ' + lock.startedAt + ': ' + String(lock.command || '').slice(0, 120) + '). ' +
      'Changing ' + target.shown + ' now changes that tree and voids the whole run. Wait for the check to finish, then make the change; ' +
      'collect other fixes meanwhile and apply them in one batch. If no check is running (its process was killed), the lock is stale: delete ' + lock.file + '.');
  }
}
allow();
