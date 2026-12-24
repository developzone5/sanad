#!/usr/bin/env node
// pre-review.mjs — every check before review, at the same time, on the repository you are in, with
// one summary.
//
// 2026-11-06: five checks ran one after another (3.5 minutes on a one-line fix), and the project's
// mechanical check read another folder and called the wrong code clean. This runs them in parallel,
// always on the git top level of --repo (default: the current folder):
//   lint        ESLint on the changed script files of each package that has it
//   types       tsc --noEmit on each package with a changed .ts/.tsx file: once per project the root
//               tsconfig.json references (tsconfig.app.json and tsconfig.node.json, as `tsc -b` does),
//               else tsconfig.app.json or tsconfig.json
//               With a test machine set (git config sanad.remoteHost, sanad.remoteRepo) both run in its clone,
//               after a sync of this folder's exact code (2026-12-06, owner: "Everything heavy runs on the other
//               PC"); when it cannot be used, or its clone lacks the tool, they run here when the package's
//               node_modules is here, and one HERE line says why. With no test machine they run here; a package
//               with no node_modules here then shows them as NOT RUN and fails the run. Never left out silently.
//   format      `dotnet csharpier check` on the changed .cs, .csproj, .props and .targets files, from the
//               folder whose tool manifest (.config/dotnet-tools.json) lists CSharpier: the project's own
//               version, CI's command; on the test machine first, as lint and types
//   build       each side's build command, named once per project: git config --add sanad.build "<folder>|<command>"
//               (2026-12-06), when a changed file under that folder is not a doc; on the test machine first, as
//               lint and types. No setting: no build, named as skipped
//   ticket      check-ticket-lines.mjs, when --lines is given
//   asserts     check-test-asserts.mjs: new test lines — a range where the exact value is known, a "nothing
//               happens" check no break run proved, and (with --check) a check line with no [Cn] test
//   commits     check-commits.mjs: one commit, a Conventional subject that ends with the ticket ID
//   size        size-check.mjs on the real change (--was <size> fails when it grew)
//   one job     one-job.mjs: over about 400 logic lines or 30 code files (user rule 2026-11-15). 2026-12-12 (PR 2
//               item 5, D5: no question in the middle of a task): over the line it is not asked here; the change is
//               kept as one job, the safe default, saved as the builder's decision for the end list (oneJobView), and
//               the check passes. The owner can still say "split it" at the push approval.
//   places     places.mjs: the list of every place that uses what the change touches (--places), searched
//               again first, then every place needs `C<n>` or `none: <reason>` (with --check, n is one of
//               its lines). With no --places: skipped for a text-only change (size tiny), else NOT RUN, a
//               failure (2026-11-12: the rule "list every place by search" was text and was skipped)
//               2026-11-18 (audit): a changed function that has callers (the size check's "callers:" row) must also be
//               in the list's `Names:`, or the places check fails with `OPEN: <name> — changed, not on the places
//               list`; with --lines and --check the siblings check also fails when those lines are not the ones
//               the siblings were recorded for.
//   siblings    siblings.mjs --check (--siblings): every sibling another agent named before code (a place with
//               the same rule or defect that the places list missed) needs `P<n>` (with --places, a place on
//               that list) or `none: <reason>`. It starts after the places check, which rewrites the list. With
//               no --siblings: skipped for a text-only change, else NOT RUN, a failure (2026-11-14: three
//               sibling fields of a focus fix were found only at the final review, a full fix round)
//   mechanical  the project's own script, when `git config sanad.mechanical <path>` is set
// A part left out because its option is missing (--lines, --check, --was) is printed as skipped.
// A .NET change is tested by the test step, not here; it is built here when the project names its build (build).
//
// Usage: node pre-review.mjs [--repo <path>] [--base <ref>] [--was <size>] [--notes <dir>] [--lines <file>] [--check <file>] [--places <file>] [--siblings <file>] [--node <path>] [--part lists|code] [--before-proof] [--no-cache]
//   --before-proof (2026-11-13): run right before red-proof.mjs. Everything runs except the proof part of
//   the test asserts check. A label, quote or commit fixed now does not void a proof; run it again after the
//   proof (Step 3.5), where every part runs.
//   --base defaults to origin/<sanad.integration | staging>; --node (or `git config sanad.node`)
//   is the Node that runs the package tools.
//   A check that passed on the exact same code, base and notes files is not run again (pre-review-cache.mjs,
//   2026-11-16: pre-review runs twice per fix round, and repeating lint and types on the test machine took half
//   of a small task's working time); it shows as `(same code: passed at <time>)`. --no-cache runs every check.
// 2026-11-19 (speed batch):
//   - Each check's line is printed when that check ends (two instant failures used to show only after the slowest
//     check, 96 s later); the summary line comes last. The places line waits for the size check, because the
//     changed functions with callers can still change it.
//   - A pass is kept by the tree, not by the commit (pre-review-cache.mjs): committing a checked tree runs only
//     the commits check again.
//   - --part lists|code runs one half only. lists: ticket lines, check lines, places, siblings (and the size
//     check, whose answer the places check needs). code: lint, types, format. A second run that finds the same
//     check running on the same code waits for it and reads its answer, so `--part code` can run in the
//     background right after the commit and the full run never starts a second lint or type check.
//   - The changed files come from change-set.mjs. A FOREIGN? answer (another session's folder sits untracked in
//     the repository) is one failed check, printed before any other check starts.
//   - --notes <dir> fills --lines, --check, --places and --siblings from the notes folder's own file names
//     (notes-dir.mjs). One of those options given with another file than the notes folder's is a usage error.
//   - A changed function with callers that is not on the places list is added to the list (writePlaces), so its
//     places show as open; the caller rows come from size-check --json (allCallers: every row, not the capped ones).
// Exit 0: every check passed. 1: a check failed. 2: usage error.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { fileKind, format as formatSize, planRecord, sizeTask } from './size-check.mjs';
import { splitOf } from './check-ticket-lines.mjs';
import { bashEnv, bashThere, gitBash } from './git-bash.mjs';
import { checkKey, claim, lookup, release, remember, runIdentity, runningNow, rememberBeforeProof, rememberFullRun, rememberRunTime, workTree, notesInputs, notesParts, inputsOf, BEFORE_PROOF_FILES } from './pre-review-cache.mjs';
import { recordLine } from './trusted.mjs';
import { changeSet, foreignLine } from './change-set.mjs';
import { noBreakPlan, SMALL_ADVICE } from './siblings.mjs';
import { holdToLimit, heldLine, workerArgs } from './cores.mjs';
import { MAX_LINES as ONE_JOB_LINES, MAX_FILES as ONE_JOB_FILES } from './one-job.mjs';
import { holdTestMachine, THIS_PC } from './test-machine-lock.mjs';
import { loadThere, placeRun, waitHere } from './place-run.mjs';
import { savedAddresses, syncedVia, withoutAddress } from './saved-address.mjs';
import { realSshInTest } from './test-ssh.mjs';
import { faultLine, remoteTool } from './remote-tools.mjs';
import { cmdShellLine, lineCommand, lineStop } from './win-command.mjs';
import { spawnInJob, spawnLineInJob } from './win-job.mjs';
import { raisedLine, raisedTool } from './raised-run.mjs';   // 1.6.4 item 8: a check on a Windows second PC, raised there
import { shortSummary, SHORT_LINES } from './run-summary.mjs';   // 1.6.4 item 1: a long output goes to a log
import { commitsSince, ticketRule, ticketTextOf } from './check-commits.mjs';
import { taskDirOf } from './notes-dir.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `pre-review.mjs — every check before review (ticket lines, test asserts, commits, size, one job, places, siblings, lint, types, format,
build), at the same time, on the repository you are in, with one summary.
Usage: node pre-review.mjs [--repo <path>] [--base <ref>] [--was <size>] [--notes <dir>] [--lines <file>] [--check <file>] [--places <file>] [--siblings <file>]
            [--node <path>] [--part lists|code] [--before-proof] [--no-cache]
  --notes fills --lines, --check, --places and --siblings from the notes folder. --before-proof: run right before red-proof.mjs.
  --part lists|code runs one half only. A check that passed on the same code is not run again; --no-cache runs every check.
Exit 0: every check passed. 1: a check failed. 2: usage error.
Example: node {script} --repo /work/shop --notes /work/notes/shop-142`);

// The task's own folder on the test machine (2026-12-06). A copy of this file without the remote tools beside it has no
// test machine: every check runs here.
// 2026-12-11 (owner, PR 1 item 3): "Sanad uses the second PC only when I type in plain English that I want it, and only
// for that task. Without that sentence all work runs on this PC, even when the settings name a second PC." The folder
// there comes from second-pc.mjs taskThere: null unless the owner asked for the second PC in this task.
// 2026-12-22 (owner, 1.6.5): readySecondPc first makes the repository's clone there when it has none (preReview).
let taskOf = () => null, readySecondPc = null;
// 2026-12-22: only a copy without the remote tools is silent; any other error of theirs is one line (remote-tools.mjs).
try { const tools = await remoteTool('second-pc.mjs'); if (tools) ({ taskThere: taskOf, readySecondPc } = tools); } catch (e) { process.stderr.write(faultLine(e) + '\n'); }

const here = path.dirname(fileURLToPath(import.meta.url));
// One shell word for Git Bash, as steps.mjs q (2026-12-09, owner: "every path in a printed command is quoted").
const word = (p) => { const v = String(p).replace(/\\/g, '/'); return /^[A-Za-z0-9_\/.:=,@%+~-]+$/.test(v) ? v : `'${v.replace(/'/g, `'\\''`)}'`; };
const SCRIPT = /\.(?:[cm]?[jt]sx?)$/i;

function git(cwd, args) {
  try { return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return ''; }
}

// 2026-12-12 (Codex review PR 109 F27): the commits check also reads the task's ticket (its notes folder, the ticket text,
// git config sanad.ticketRequired and the branch's no-ticket mark), none of which is in the tree. Its kept pass is keyed
// with that ticket rule too, read as check-commits.mjs reads it, so a new ticket ID runs the check again.
function commitsInputs(repo, notes) {
  const top = git(repo, ['rev-parse', '--show-toplevel']) || repo;
  let dir = notes ? path.resolve(notes) : '', problem = '';
  if (!dir) { try { dir = taskDirOf(top); } catch (e) { problem = String(e && e.message).split('\n')[0]; } }
  const branch = git(top, ['symbolic-ref', '--short', '-q', 'HEAD']);
  const noTicket = !!branch && git(top, ['config', '--get', `branch.${branch}.sanadNoTicket`]) === 'true';
  const rule = ticketRule({ ticketRequired: git(top, ['config', '--get', 'sanad.ticketRequired']), noTicket, notes: dir });
  return JSON.stringify({ rule, problem, ticket: crypto.createHash('sha256').update(ticketTextOf(dir).text).digest('hex') });
}
// The cache key of one check (pre-review-cache.mjs checkKey), with the ticket inputs for the commits check.
function keyOf(c, ident, notes) {
  const key = checkKey(c, ident);
  if (!key || c.name !== 'commits') return key;
  return crypto.createHash('sha256').update(key + '\n' + commitsInputs(c.cwd || '.', notes)).digest('hex');
}

// 2026-11-19: both lists come from the one change set (change-set.mjs), so every tool counts the same files.
// `set`: a change set already read for this run.
export function changedFiles(repo, base, set = changeSet(repo, base)) {
  const gone = new Set(set.deleted);
  return set.files.filter(f => !gone.has(f) && fs.existsSync(path.join(repo, f)));
}

// 2026-11-18 (audit): every changed path, deleted ones included, for the text-only rule: a deleted test or code
// file is a change that is not text.
export function allChangedPaths(repo, base, set = changeSet(repo, base)) {
  return [...set.files];
}

// The build-info file of one type check: one per package folder and config, outside the repo. The gate's own type
// check names the same file, so it also reads only what changed.
// The last word of a check for the second PC may be { tempFile: <name> }: a file in that PC's temp folder (second read of PR
// 118: the type check's cache went to a folder named "%TEMP%" in the code). On Windows it is written as "%TEMP%\<name>",
// in quotes, after the line's other words were made literal: a temp folder with a space stays one word, and no file name
// of the change is ever read as it (third read: a text placeholder rewrote a file named like it).
const tscInfoName =(where, config) => 'sanad-tsc-' + crypto.createHash('sha1').update(String(where).toLowerCase() + config).digest('hex').slice(0, 12) + '.tsbuildinfo';
export function tscInfoFile(pkg, config) {
  return path.join(os.tmpdir(), tscInfoName(pkg, config));
}

// --part: one half of the checks. lists also holds the size check: the places check needs its answer.
const LISTS = /^(?:ticket lines|check lines|places|siblings)$/;
const CODE = /^(?:lint|types|format|build) /;
export const PARTS = ['lists', 'code'];
const inPart = (part, name) => (part === 'lists' ? LISTS.test(name) || name === 'size' : CODE.test(name));

// 2026-11-18 (audit): a locale script (.ts/.js) is text only while its changed lines (strings and comments
// taken out) hold no code: no function, arrow, import, call or control word.
const CODE_WORDS = /\b(?:function|import|return|if|else|for|while|switch|throw|new|class|await|async|const|let|var)\b|=>|\w\s*\(/;
function localeHoldsCode(repo, base, file) {
  if (!SCRIPT.test(file)) return false;
  const from = git(repo, ['merge-base', base, 'HEAD']);
  let text = git(repo, ['diff', '-U0', from, '--', file]).split(/\r?\n/).filter(l => /^[+-](?![+-]{2} )/.test(l)).map(l => l.slice(1)).join('\n');
  if (!text) { try { text = fs.readFileSync(path.join(repo, file), 'utf8'); } catch { text = ''; } }
  const bare = text.replace(/`(?:\\.|[^`\\])*`|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g, '""').replace(/\/\/.*$/gm, '');
  return CODE_WORDS.test(bare);
}

// The nearest folder above a file that holds a package.json, up to the repo root.
function packageOf(repo, file) {
  for (let dir = path.dirname(path.join(repo, file)); dir.length >= repo.length; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
    if (dir === repo) break;
  }
  return null;
}

// The nearest folder above a file whose .config/dotnet-tools.json lists CSharpier, up to the repo root.
function csharpierRootOf(repo, file) {
  for (let dir = path.dirname(path.join(repo, file)); dir.length >= repo.length; dir = path.dirname(dir)) {
    try {
      const manifest = path.join(dir, '.config', 'dotnet-tools.json');
      if (fs.existsSync(manifest) && /csharpier/i.test(fs.readFileSync(manifest, 'utf8'))) return dir;
    } catch { /* unreadable manifest: keep looking up */ }
    if (dir === repo) break;
  }
  return null;
}

// A tsconfig file is JSON with comments and trailing commas: both are dropped (outside strings) before
// JSON.parse. null when the file is missing or still not JSON.
export function readJsonc(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); } catch { return null; }
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1); i = j;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 1;
    } else if (c === ',' && /^\s*(?:\/\/[^\n]*\s*|\/\*[\s\S]*?\*\/\s*)*[}\]]/.test(text.slice(i + 1))) {
      // a trailing comma: dropped
    } else out += c;
  }
  try { return JSON.parse(out); } catch { return null; }
}

// 2026-11-12 (audit C15): types ran only tsconfig.app.json, so vite.config.ts and vitest.config.ts (in
// tsconfig.node.json) were never type checked here, while `tsc -b` in the build checks both. Each project
// the root tsconfig.json references is its own check; a package with no references keeps the one config.
export function tsProjects(pkg) {
  const root = readJsonc(path.join(pkg, 'tsconfig.json'));
  const refs = root && Array.isArray(root.references) ? root.references.map(r => (r && typeof r.path === 'string' ? r.path : '')).filter(Boolean) : [];
  if (refs.length) {
    return refs.map(ref => {
      const config = ref.replace(/\\/g, '/').replace(/^\.\//, '');
      const label = /\.json$/i.test(config) ? path.posix.basename(config).replace(/^tsconfig\.?/i, '').replace(/\.json$/i, '') : '';
      return { config, label: label || config };
    });
  }
  const config = ['tsconfig.app.json', 'tsconfig.json'].find(c => fs.existsSync(path.join(pkg, c)));
  return config ? [{ config, label: '' }] : [];
}

// Does the package's own package.json list this tool? Then its check is owed, installed here or not.
function lists(pkg, tool) {
  try {
    const json = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8'));
    return Boolean((json.devDependencies && json.devDependencies[tool]) || (json.dependencies && json.dependencies[tool]));
  } catch { return false; }
}

// The test machine and this work folder's own folder there (git config sanad.remoteHost, sanad.remoteRepo,
// sanad.remoteNode; 2026-12-06: the task folder beside the clone, task-folder.mjs), or null when one of the two is not set
// or the owner did not ask for the second PC in this task (2026-12-11, second-pc.mjs).
// 2026-12-20 (Codex review of PR 118): `notes` names the task whose "not on pc2" counts (--notes), when it holds a task.
export function remoteOf(repo, notes = '') {
  const t = taskOf(repo, notes && fs.existsSync(path.join(notes, 'task.json')) ? { notes } : undefined);
  return t ? { host: t.host, repo: t.folder, node: t.node, project: t.project } : null;
}

// One command in a folder of the clone on the test machine, as the line its shell runs. `more`: commands that run after
// it in the same folder, each only when the one before passed.
function remoteLine(remote, rel, words, ...more) {
  const windows = /^[A-Za-z]:\//.test(remote.repo);
  const dir = remote.repo + (rel && rel !== '.' ? '/' + rel : '');
  const q = (a) => (/[\s"&|<>^()]/.test(a) ? '"' + a.replace(/"/g, '\\"') + '"' : a);
  // 2026-11-25 (owner, test 4): the pinned Node's folder goes first on the path too, so a program the check starts
  // (npx, npm, a child node) finds the pinned Node, not the machine's own. A folder with a sign the shell reads is left off.
  const nodeDir = /[\\/]/.test(remote.node || '') ? path.posix.dirname(String(remote.node).replace(/\\/g, '/')) : '';
  const first = !nodeDir || /["'%&|<>^`$!;\r\n]/.test(nodeDir) ? '' : windows ? `set "PATH=${nodeDir.replace(/\//g, '\\')};%PATH%" && ` : `PATH='${nodeDir}':"$PATH"; `;
  // A command given as one string (a build named in sanad.build) goes to the shell as written: its `&&` must stay `&&`.
  // 2026-12-13 (Codex re-check r2, PR 110 F5): on a Windows clone cmd.exe dropped its ^ and expanded "%OS%"; a line with
  // no operator now keeps its words literal there (win-command.mjs cmdShellLine), as the same build does here.
  // 2026-12-20 (Codex attack on PR 118): a changed file named `%OS%.js` was checked as `Windows_NT.js`; the words of every
  // command are literal now, a file's name too.
  const one = (w) => {
    if (typeof w === 'string') return windows ? cmdShellLine(w) : w;
    const last = w[w.length - 1], temp = last && typeof last === 'object' ? String(last.tempFile) : '';
    const line = (temp ? w.slice(0, -1) : w).map(q).join(' '), literal = windows ? cmdShellLine(line) : line;
    return temp ? `${literal} ${windows ? `"%TEMP%\\${temp}"` : `/tmp/${temp}`}` : literal;
  };
  const cmds = [words, ...more].map(one).join(' && ');
  return windows ? `${first}cd /d ${q(dir.replace(/\//g, '\\'))} && ${cmds}` : `${first}cd '${dir}' && ${cmds}`;
}

// 2026-12-06 (owner, part 2: "a task in a project: lint, types, format and build also run on the other PC"): the build
// commands of a project, one per side, named once: `git config --add sanad.build "<folder>|<command>"` (the folder is
// relative to the repository's top; `.` is the top). An entry that cannot be used is kept with its reason.
export function buildsOf(repo) {
  let raw = '';
  try { raw = execFileSync('git', ['config', '--get-all', 'sanad.build'], { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return []; }
  return raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((entry) => {
    const bar = entry.indexOf('|');
    const folder = (bar < 0 ? '' : entry.slice(0, bar)).trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/+$/, '') || '.';
    const command = bar < 0 ? '' : entry.slice(bar + 1).trim();
    let bad = '';
    if (bar < 0 || !command) bad = `the setting sanad.build "${entry}" names no command: it is "<folder>|<command>"`;
    else if (path.isAbsolute(folder) || /^[A-Za-z]:/.test(folder) || folder.split('/').includes('..')) bad = `the setting sanad.build "${entry}" names a folder outside the repository`;
    else if (!fs.existsSync(path.join(repo, folder))) bad = `the setting sanad.build "${entry}" names a folder that is not in this repository`;
    return { entry, folder, command, bad };
  });
}
// The old paths of the files a change moved (renamed), from the merge base to the work tree (or to --at).
function movedAway(repo, set) {
  if (!set?.mergeBase) return [];
  try {
    const out = execFileSync('git', ['diff', '--name-status', '-z', '--find-renames', set.mergeBase, ...(set.at ? [set.at] : []), '--'], { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).split('\0');
    const old = [];
    for (let i = 0; i < out.length; i++) if (/^R/.test(out[i])) { old.push(out[i + 1]); i += 2; } else i++;
    return old.filter(Boolean);
  } catch { return []; }
}
const underFolder = (file, folder) => folder === '.' || file === folder || file.startsWith(folder + '/');
const sshArgs = (remote, line) => ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=30', remote.host, line];

// `remote`: the test machine (remoteOf); undefined reads it from git config, null means none.
// `part`: 'lists' or 'code' (--part). `set`: the change set of this run, when it is already read. `breaks`: the
// break list of the notes folder, `proofs`: each test folder's proof command [{ name, cmd, cwd }] (from --notes; `proof`
// and `proofCwd`: one command and its folder, as before).
export function planChecks({ repo, base, was, lines, check, places, siblings, node, remote, beforeProof, part, set, breaks, proof, proofCwd, proofs, notes }) {
  if (!set) set = changeSet(repo, base);
  // 2026-12-07 (bench 10, problem 1): a break list in the folder of a task whose saved size is Small (or text) is no
  // break plan: no break plan check, and the test asserts check is not told there is one (`smallBreaks`: say the advice).
  const smallBreaks = Boolean(beforeProof && breaks && noBreakPlan(path.dirname(path.resolve(repo, breaks))));
  if (smallBreaks) breaks = null;
  const files = changedFiles(repo, base, set);
  const checks = [];
  if (remote === undefined) remote = remoteOf(repo, notes);
  const byPackage = new Map();
  for (const f of files.filter(f => SCRIPT.test(f))) {
    const pkg = packageOf(repo, f);
    if (!pkg) continue;
    if (!byPackage.has(pkg)) byPackage.set(pkg, []);
    byPackage.get(pkg).push(path.relative(pkg, path.join(repo, f)).replace(/\\/g, '/'));
  }
  // 2026-12-06 (owner, part 2: "Everything heavy runs on the other PC"): with a test machine set, lint, types, format and
  // build run there first, also when the package's tools are installed here. When it cannot be used (no answer, busy,
  // not clean) or its clone lacks the tool, a check whose tools are here runs here, and one line says so (`local`).
  // `stack` (2026-12-07, speed part 1, task 3): the code a lint, types or format check reads (pre-review-cache.mjs stackTree).
  const place = ({ kind, name, detail, rel, words, more = [], local, owedWhy, serial, stack }) => {
    const localName = `${kind} ${name}${detail ? ` (${detail})` : ''}`;
    if (remote) {
      checks.push({ name: `${kind} ${name} (${[detail, `on ${remote.host}`].filter(Boolean).join(', ')})`, kind, ...(stack ? { stack } : {}), cmd: 'ssh', args: sshArgs(remote, remoteLine(remote, rel, words, ...more)), cwd: repo, remote: true,
        ...(remote.project ? { raise: { node: remote.node, project: remote.project } } : {}),
        ...(serial ? { serial: serial.there } : {}), ...(local ? { local: { ...local, name: localName, ...(stack ? { stack } : {}), ...(serial ? { serial: serial.here } : {}) } } : {}) });
    } else if (local) checks.push({ ...local, name: localName, ...(stack ? { stack } : {}), ...(serial ? { serial: serial.here } : {}) });
    else checks.push({ name: localName, notRun: owedWhy });
  };
  for (const [pkg, list] of byPackage) {
    const name = path.relative(repo, pkg).replace(/\\/g, '/') || '.';
    const count = `${list.length} file${list.length === 1 ? '' : 's'}`;
    // 2026-11-11 (LRK-842, LRK-843): a task's own folder (a new git worktree) has no node_modules, so lint
    // and types were left out without a word, and the summary still read "6 of 6 checks passed". A check
    // the package lists is owed: it runs here, or in the clone on the test machine, or shows as NOT RUN.
    const owedWhy = `no node_modules in ${name}, and no test machine is set (git config sanad.remoteHost and sanad.remoteRepo): run \`npm ci\` in ${name}, then pre-review again.`;
    // Warnings do not fail this check (2026-11-12): 14 of the project's 757 script files carry old warnings, and
    // a task that edits one of them would go red for lines it did not write.
    const eslint = path.join(pkg, 'node_modules', 'eslint', 'bin', 'eslint.js');
    const lintHere = fs.existsSync(eslint) ? { cmd: node, args: [eslint, ...list], cwd: pkg } : null;
    if (lintHere || lists(pkg, 'eslint')) place({ kind: 'lint', stack: 'js', name, detail: count, rel: name, words: [remote?.node, 'node_modules/eslint/bin/eslint.js', ...list], local: lintHere, owedWhy });
    const tsc = path.join(pkg, 'node_modules', 'typescript', 'bin', 'tsc');
    if (list.some(f => /\.tsx?$/i.test(f)) && (fs.existsSync(tsc) || lists(pkg, 'typescript'))) {
      for (const { config, label } of tsProjects(pkg)) {
        // Incremental, with its build info outside the repo: a repeat run reads only what changed.
        // `serial`: two type checks of one project write one build-info file, so they never run at the same
        // time, also when their code differs (a background `--part code`, then an edit and the full run).
        const hereInfo = tscInfoName(pkg, config), thereInfo = remote ? tscInfoName(remote.repo + '/' + name, config) : '';
        const typesHere = fs.existsSync(tsc) ? { cmd: node, args: [tsc, '-p', config, '--noEmit', '--incremental', '--tsBuildInfoFile', tscInfoFile(pkg, config)], cwd: pkg } : null;
        place({ kind: 'types', stack: 'js', name, detail: label, rel: name, local: typesHere, owedWhy, serial: { here: 'one-' + hereInfo, there: 'one-' + thereInfo },
          words: [remote?.node, 'node_modules/typescript/bin/tsc', '-p', config, '--noEmit', '--incremental', '--tsBuildInfoFile', { tempFile: thereInfo }] });
      }
    }
  }
  // 2026-11-10 (PR #767): CI's format check failed on two C# files that came in an earlier commit. The commit
  // guard checks only the files staged right then, and the user's own push runs no hook. Every changed .cs
  // file is checked here, with the same command CI runs. 2026-11-12 (audit C15): CSharpier 1.x also formats
  // .csproj, .props and .targets files, and CI runs it on the whole folder: changed ones are checked too.
  const byTool = new Map();
  for (const f of files.filter(f => /\.(?:cs|csproj|props|targets)$/i.test(f))) {
    const dir = csharpierRootOf(repo, f);
    if (!dir) continue;
    if (!byTool.has(dir)) byTool.set(dir, []);
    byTool.get(dir).push(path.relative(dir, path.join(repo, f)).replace(/\\/g, '/'));
  }
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  for (const [dir, list] of byTool) {
    const name = path.relative(repo, dir).replace(/\\/g, '/') || '.';
    const cs = list.filter(f => /\.cs$/i.test(f)).length;
    const what = [cs ? plural(cs, 'C# file') : '', list.length - cs ? plural(list.length - cs, 'project file') : ''].filter(Boolean).join(', ');
    // There the project's tools are restored first (a clone that never ran `dotnet tool restore` has no CSharpier).
    place({ kind: 'format', stack: 'dotnet', name, detail: what, rel: name, words: ['dotnet', 'tool', 'restore', '--verbosity', 'quiet'], more: [['dotnet', 'csharpier', 'check', ...list]],
      local: { cmd: 'dotnet', args: ['csharpier', 'check', ...list], cwd: dir } });
  }
  // 2026-11-18 (audit finding 6): a genuine text-only change (every file is a doc or locale text: no test, no style, no
  // code) is asked for no new test (loop.md, Text only): the ticket-lines and tag checks are left out, named as skipped.
  const everyPath = allChangedPaths(repo, base, set);
  const textOnly = everyPath.length > 0 && everyPath.every(f => ['doc', 'locale'].includes(fileKind(f)) && !(fileKind(f) === 'locale' && localeHoldsCode(repo, base, f)));
  // 2026-12-06 (owner, part 2): the build. Each side the project names (buildsOf) is built when a changed file under its
  // folder is not a doc; on the test machine first, here when it cannot be used. No setting: no build, and one line says so.
  // A build of one folder writes one output, so two never run at the same time (`serial`).
  let buildSkip = null;
  const builds = buildsOf(repo);
  // The change set names a moved file by its new path only; the side it left changed too (review, 2026-12-06).
  const movedFrom = builds.length ? movedAway(repo, set) : [];
  if (!builds.length) { if (!textOnly && everyPath.some((f) => fileKind(f) !== 'doc')) buildSkip = { name: 'build', why: 'no build is named: git config --add sanad.build "<folder>|<command>", one per side' }; }
  for (const b of builds) {
    if (b.bad) { checks.push({ name: `build ${b.folder}`, notRun: b.bad }); continue; }
    if (![...everyPath, ...movedFrom].some((f) => underFolder(f, b.folder) && fileKind(f) !== 'doc')) continue;
    // 2026-12-13 (Codex re-check r2, PR 110 F7, F8, F9): a build a Windows test machine's cmd.exe could not get word for
    // word (win-command.mjs lineStop) is a setup stop that names the word, not a run with a changed word.
    const stop = remote && /^[A-Za-z]:\//.test(remote.repo) ? lineStop(b.command, { platform: 'win32', remote: true }) : '';
    if (stop) { checks.push({ name: `build ${b.folder}`, notRun: stop }); continue; }
    const key = 'build-' + crypto.createHash('sha1').update(b.folder.toLowerCase()).digest('hex').slice(0, 12);
    place({ kind: 'build', name: b.folder, detail: '', rel: b.folder, words: b.command, serial: { here: key + '-here', there: key + '-there' },
      local: { cmd: b.command, args: [], cwd: path.join(repo, b.folder), shell: true } });
  }
  if (lines && !textOnly) checks.push({ name: 'ticket lines', cmd: process.execPath, args: [path.join(here, 'check-ticket-lines.mjs'), '--lines', lines, '--repo', repo, '--base', base], cwd: repo });
  // 2026-11-16: the Check lines' sources were read only by review-brief, after the proof; a line in the wrong shape
  // passed both pre-review runs. Checked here, in the first run.
  if (lines && check) checks.push({ name: 'check lines', cmd: process.execPath, args: [path.join(here, 'review-brief.mjs'), '--coverage', '--lines', lines, '--check', check], cwd: repo, show: true });
  // 2026-11-19 (owner yes): the tests-only light path. With `git config sanad.testsOnlyLane true`, a change size-check
  // calls tests only skips the new-test evidence part (one line says why). Switch off: the check runs as before.
  const lightLane = testsOnlyLane(repo, base);
  checks.push({ name: 'test asserts', cmd: process.execPath, args: [path.join(here, 'check-test-asserts.mjs'), '--repo', repo, '--base', base, ...(check && !textOnly ? ['--check', check] : []), ...(beforeProof ? ['--before-proof', ...(breaks ? ['--break-plan'] : [])] : []), ...(lightLane ? ['--tests-only-lane'] : [])], cwd: repo, show: true });
  // 2026-12-12 (Codex review PR 109 F26): the notes folder this run was given decides whether the subject needs the
  // task's ticket ID; without it the commit check read this work tree's task pointer, which may name another folder.
  checks.push({ name: 'commits', cmd: process.execPath, args: [path.join(here, 'check-commits.mjs'), '--repo', repo, '--base', base, ...(notes ? ['--notes', notes] : [])], cwd: repo });
  // 2026-11-19: asked as data (--json). The text shown is made from it (sizeView), and every caller row is kept
  // for the places check: the printed rows are capped.
  checks.push({ name: 'size', cmd: process.execPath, args: [path.join(here, 'size-check.mjs'), '--repo', repo, '--base', base, ...(was ? ['--was', was] : []), '--json'], cwd: repo, show: true });
  checks.push({ name: 'one job', cmd: process.execPath, args: [path.join(here, 'one-job.mjs'), '--repo', repo, '--base', base], cwd: repo, show: true });
  // 2026-11-12: the list is searched again in this folder before the check, so a place that appeared after
  // it was written (a new caller, a sibling path) shows as open and cannot be missed.
  if (places) checks.push({ name: 'places', cmd: process.execPath, args: [path.join(here, 'places.mjs'), '--refresh', places, '--repo', repo, '--check', places, ...(check ? ['--check-lines', check] : [])], cwd: repo, show: true });
  // 2026-11-14: a P<n> outcome is looked up in the places list, which the places check rewrites as it refreshes
  // it: this check starts when that one has ended (`after`), never while the list is half written.
  // 2026-11-19 (owner decision 8): the second look is tied to the ticket lines only, so one added check line no
  // longer asks for it again; the siblings check gets the ticket lines alone.
  if (siblings) checks.push({ name: 'siblings', cmd: process.execPath, args: [path.join(here, 'siblings.mjs'), '--check', siblings, ...(places ? ['--places', places] : []), ...(lines ? ['--lines', lines] : [])], cwd: repo, show: true, after: 'places' });
  const mechanical = git(repo, ['config', '--get', 'sanad.mechanical']);
  if (mechanical) checks.push({ name: 'mechanical', cmd: process.execPath, args: [mechanical, '--repo', repo, '--base', base], cwd: repo, show: true });
  // 2026-11-19: a break list with a mistake was found only by the proof, after the test machine was in use. With
  // --before-proof and the notes folder's break list, the proof's own checks before any run are one check here
  // (red-proof.mjs --check-plan: local, no test machine, no copy).
  // One check per test folder of the task (re-check 3, 2026-11-23: with two, only the first was checked, and the
  // pass counted for both). Every side's proof runs the same break list, so each side checks it with its own command.
  const sides = (Array.isArray(proofs) && proofs.length ? proofs : [{ cmd: proof, cwd: proofCwd }]).filter((s) => s && Array.isArray(s.cmd) && s.cmd.length);
  const planKnown = sides.length > 0;
  if (beforeProof && breaks) for (const s of sides) checks.push({ name: sides.length > 1 ? `break plan (${s.name || s.cwd || 'tests'})` : 'break plan', cmd: process.execPath, args: [path.join(here, 'red-proof.mjs'), '--repo', repo, '--breaks', breaks, '--base', base, ...(s.cwd ? ['--cwd', s.cwd] : []), '--check-plan', '--', ...s.cmd], cwd: repo });
  // 2026-11-23 (owner): with a break list and no test command the check was only named as skipped, and run 3 of the small
  // task went to its proofs with the plan unchecked. It is a failed check now: name the command, and it runs.
  if (beforeProof && breaks && !planKnown) checks.push({ name: 'break plan', notRun: 'the notes folder names no test command (task.json), so the break plan cannot be checked before the proof: start the task with it — node <gate>/sanad.mjs start --repo <repo> --notes <notes> --side <name> [--cwd <dir>] -- <test command> — then run pre-review again.' });
  // 2026-11-12 (audit C14): with no --lines, --check or --was those parts were left out without a word, and
  // the summary still read "N of N checks passed". Each is named as skipped (not a failure).
  const skipped = [
    lines ? (textOnly ? { name: 'ticket lines', why: 'a text-only change' } : null) : { name: 'ticket lines', why: 'no --lines' },
    check ? (textOnly ? { name: 'test labels', why: 'a text-only change' } : null) : { name: 'test labels', why: 'no --check' },
    was ? null : { name: 'size growth', why: 'no --was' },
    buildSkip,
  ].filter(Boolean);
  if (part) {
    const lists = part === 'lists';
    return { files, checks: checks.filter(c => inPart(part, c.name)), remote, skipped: lists ? skipped.filter(s => s.name !== 'test labels' && s.name !== 'build') : skipped.filter(s => s.name === 'build'), placesOwed: lists && !places, siblingsOwed: lists && !siblings, smallBreaks };
  }
  return { files, checks, remote, skipped, placesOwed: !places, siblingsOwed: !siblings, smallBreaks };
}

// With no --places, the size check's answer decides (preReview): a text-only change (size tiny) skips the
// list; any other change owes it, and the run fails with the command that makes it (2026-11-12).
export function placesWithout(sizeOut, repo) {
  if (/^SIZE: tiny\b/m.test(String(sizeOut || ''))) return { skipped: { name: 'places', why: 'a text-only change' } };
  const cmd = `node ${word(path.join(here, 'places.mjs'))} --repo ${word(repo)} --names <names> --out <notes>/places.md`;
  return { result: { name: 'places', notRun: true, code: 1, ms: 0, out: `list every place that uses what you change: ${cmd}` } };
}

// The same rule for the sibling check (2026-11-14): a text-only change skips it; any other change owes it, and
// the run fails with the steps that make it.
export function siblingsWithout(sizeOut, repo) {
  if (/^SIZE: tiny\b/m.test(String(sizeOut || ''))) return { skipped: { name: 'siblings', why: 'a text-only change' } };
  const cmd = `node ${word(path.join(here, 'siblings.mjs'))} --brief --notes <notes> --repo ${word(repo)}`;
  return { result: { name: 'siblings', notRun: true, code: 1, ms: 0, out: `look for the places the list misses, before code: ${cmd}; launch the line it prints, then --record <report> --notes <notes>, and give pre-review --siblings <notes>/siblings.md` } };
}

// 2026-11-18 (audit): the places list passed ("PLACES: 3 place(s), 0 open") while the size check of the same run printed
// "callers: ensureDue ×1 …; lateness ×3 …": a changed function with callers that was on no list, because nothing
// compared the functions the change touches with the names the list searched. The size check's caller rows are the
// changed functions that have callers (a row with ×0 is not named); each name that is not in the list's `Names:` is
// returned. `more`: how many changed functions the size check did not print (its rows are capped), which this
// cannot compare.
// 2026-11-18 (repair round): (1) a member of an object ("assignmentsApi.publishNow ×3", the project's API file shape)
// did not match the row and was skipped without a word: a dotted name is read, and it is searched when the list holds
// the full name or its last part; an entry that cannot be read is returned in `unreadable`, and fails the check.
// (2) a handler declared inside a function and called only inside that same function (a form's own handleSubmit)
// is not shared: it owes no name. That needs `opts.repo` and `opts.changed` (the changed files) to read the code;
// without them every changed function with callers is owed, as before.
const NAME = '[A-Za-z_$][\\w$]*(?:\\.[A-Za-z_$][\\w$]*)*';
// One line as code only: strings emptied, comments removed (a short local copy: this script runs alone, with no
// other script of the folder, in the lock-start test).
const codeOnly = (line) => String(line).replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""').replace(/\/\*.*?\*\//g, ' ').replace(/\/\/.*$/, '');
export function unsearchedCallers(sizeOut, listed, opts = {}) {
  const row = /^\s*callers: (.*)$/m.exec(String(sizeOut || ''));
  const names = [], unreadable = [], seen = new Set(listed || []);
  let more = 0;
  for (const raw of row ? row[1].split('; ') : []) {
    const entry = raw.trim();
    const m = new RegExp(`^(?:[^\\s:;]+:)?(${NAME}) ×(\\?|\\d+)`).exec(entry);
    if (m) {
      const last = m[1].slice(m[1].lastIndexOf('.') + 1);
      if (m[2] !== '0' && !seen.has(m[1]) && !seen.has(last) && !localHandler(m, entry, opts)) { seen.add(m[1]); names.push(m[1]); }
      continue;
    }
    const k = /^\(\+(\d+) more /.exec(entry);
    if (k) more = Number(k[1]);
    else if (entry) unreadable.push(entry);
  }
  return { names, more, unreadable };
}

// A changed function that is declared inside another function and called only inside it: every caller is listed
// ("×n" with n files:lines), all in one file, and that file declares the name once, within one function's braces
// that hold every caller line. Anything else (a caller outside, a name declared twice, an object member, a file that
// cannot be read, a capped list) is shared.
function localHandler(m, entry, { repo, changed } = {}) {
  if (!repo || !changed || !/^\d+$/.test(m[2]) || m[1].includes('.')) return false;
  const where = /\[([^\]]*)\]\s*$/.exec(entry);
  if (!where) return false;
  const spots = where[1].split(',').map(s => /^(.+):(\d+)$/.exec(s.trim()));
  if (spots.some(s => !s) || spots.length !== Number(m[2])) return false;
  const files = [...new Set(spots.map(s => s[1]))];
  if (files.length !== 1 || !/\.[cm]?[jt]sx?$/i.test(files[0])) return false;
  const found = files[0].includes('/') ? changed.filter(f => f === files[0]) : changed.filter(f => path.basename(f) === files[0]);
  if (found.length !== 1) return false;
  let lines;
  try { lines = fs.readFileSync(path.join(repo, found[0]), 'utf8').split(/\r?\n/); } catch { return false; }
  const decl = new RegExp(`(?:\\bfunction\\s+|\\b(?:const|let|var)\\s+)${m[1].replace(/\$/g, '\\$')}\\b`);
  const at = lines.map((l, i) => (decl.test(codeOnly(l)) ? i : -1)).filter(i => i >= 0);
  if (at.length !== 1) return false;
  // The unmatched `{` above the declaration, and the line where it closes.
  let need = 0, open = -1;
  for (let k = at[0] - 1; k >= 0 && open < 0; k--) {
    const code = codeOnly(lines[k]);
    for (let c = code.length - 1; c >= 0; c--) {
      if (code[c] === '}') need++;
      else if (code[c] === '{') { if (need) need--; else { open = k; break; } }
    }
  }
  if (open < 0 || !/(?:=>|\))\s*(?::\s*[\w<>\[\]|. ]+)?\s*\{?\s*$/.test(codeOnly(lines[open]).replace(/\{\s*$/, '').trimEnd())) return false;
  let depth = 0, end = -1;
  for (let k = open; k < lines.length && end < 0; k++) {
    for (const ch of codeOnly(lines[k])) { if (ch === '{') depth++; else if (ch === '}' && --depth === 0) { end = k; break; } }
  }
  return end >= 0 && spots.every(s => Number(s[2]) - 1 > open && Number(s[2]) - 1 <= end);
}

// Puts this folder's exact code in its own folder on the test machine (scripts/remote/remote-sync.sh). 2026-12-06: each
// task has its own folder there (task-folder.mjs), so another task's check no longer stops this sync; a check that
// runs in this task's own folder still does (remote-busy.mjs, inside the sync).
// 2026-12-16 (owner, family 54): the tool first chooses where the run goes (place-run.mjs placeRun, measured load);
// when this PC takes it, nothing is synced and the checks whose tools are here run here. `placed` is the run's record line.
// `place`: placeRun, or a test's stand-in (preReview's opts.place), so a test never reads this PC's real load.
async function syncRemote(repo, remote, say = () => {}, place = placeRun) {
  const p = await place({ host: remote.host, sshArgs: sshArgs(remote, '').slice(0, -1), windows: /^[A-Za-z]:\//.test(remote.repo), cwd: repo, say });
  say(`  PLACED: ${p.line}`);
  // Round 4 (r4 f4): neither PC had room until the limit: nothing that would go there runs, here neither (`stop`).
  // 1.6.4 item 3: placeRun sends a run here only when the second PC does not answer, so a run placed here is a "down" one.
  if (p.where !== 'there') return { ok: false, text: p.why, placed: p.line, ...(p.where === 'none' ? { stop: true } : { roomChecked: true, down: true }) };
  // 2026-11-19: not a blocking call any more. The checks that run here start and print while the sync runs;
  // only the checks on the test machine wait for it.
  return new Promise(resolve => {
    const done = (out) => {
      const synced = SYNCED_LINE.exec(out);
      const via = synced ? syncedVia(out, repo) : '';
      const text = synced ? '' : (out.split(/\r?\n/).find(l => l.trim()) || 'the sync printed nothing').trim();
      // Round 4 (r4 f6): a failed sync sends the checks here, so the record names this PC and why.
      // 2026-12-20 (owner, 1.6.4 items 2 and 3): "If the copy fails or differs, stop that run and say so in one line ...
      // When pc2 is reachable, no build, package install or test runs on the main PC." Only a second PC that does not
      // answer (REMOTE-DOWN) or is not there (NO-REMOTE) sends the checks here (`down`); any other failed copy stops them.
      const down = !synced && /^(?:REMOTE-DOWN|NO-REMOTE)\b/m.test(out);
      resolve({ ...(synced ? { ok: true, tree: synced[1], via } : { ok: false, text, down }), placed: synced ? p.line : down ? `this PC — ${remote.host} could not be used (${text})` : `nowhere — the copy to ${remote.host} failed (${text})` });
    };
    let out = '', child;
    // 2026-12-10 (plugin PR): the plugin's own script, never the home folder's; SANAD_REMOTE_DIR names stand-ins (tests).
    const script = path.join(process.env.SANAD_REMOTE_DIR || path.resolve(here, '..', '..', '..', 'scripts', 'remote'), 'remote-sync.sh');
    // 2026-12-16 (Codex review PR 113, family 17, B13): the services this task started there are held for this run's own
    // upper limit (SERVICES_HOLD_MINUTES), not remote-sync.sh's guess of 120 minutes.
    try { child = spawn(gitBash().exe, [script], { cwd: repo, env: bashEnv({ ...process.env, SANAD_SERVICES_HOLD_MINUTES: String(SERVICES_HOLD_MINUTES) }), windowsHide: true, timeout: SYNC_LIMIT_MS, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { done(String(e.message)); return; }
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    child.on('error', e => done(out || String(e.message)));
    child.on('close', () => done(out));
  });
}

// remote-sync.sh's last line: `SYNCED <host>:<folder> <commit> tree <tree>`; the folder may hold a space (review, 2026-12-06).
// The longest a sync may take: longer than one package install there (task-folder.mjs, 15 minutes).
export const SYNC_LIMIT_MS = 20 * 60 * 1000;
export const SYNCED_LINE = /^SYNCED .+ [0-9a-f]{7,} tree ([0-9a-f]{7,})\s*$/m;
// 2026-12-16 (Codex review PR 113, family 17, B13): the upper limit of a pre-review run on the second PC, from the start of
// its sync: the sync itself, the wait for a check's turn (inTurn), and the check there (runOne's limit for a remote check).
export const REMOTE_CHECK_MS = 10 * 60 * 1000;
export const TURN_WAIT_MS = 2400 * 250;
export const SERVICES_HOLD_MINUTES = Math.ceil((SYNC_LIMIT_MS + TURN_WAIT_MS + REMOTE_CHECK_MS) / 60000);

// A run on the test machine that gave no answer about the code: the connection was lost (ssh's own exit 255), or the
// clone there lacks the tool (a package or a .NET tool that is not installed in it). '' for any other answer.
// A build's own failure is never read as a missing tool: only a lost connection sends it here (review, 2026-12-06).
const answersNow = (c) => loadThere(c.args.slice(0, -1), { windows: true, ssh: c.cmd }).answered;
export function lostThere(r, kind = '') {
  if (!r || r.code === 0) return '';
  if (r.code === 255) return 'the connection was lost (ssh exit 255)';
  const out = String(r.out || '');
  if ((kind === 'lint' || kind === 'types') && /Cannot find module '[^']*node_modules[\\/](?:eslint|typescript)[\\/]/.test(out)) return 'its clone has no installed packages for this check';
  if (kind === 'format' && /Could not execute because the specified command or file was not found/i.test(out)) return 'its clone has no CSharpier';
  return '';
}

// 2026-12-18 (owner): a build for a Windows second PC that names bash gets Git's own bash there (git-bash.mjs bashThere).
// No Git Bash there: a failed check with that line. No answer: ssh's own 255, as for every lost connection (lostThere).
// 2026-12-20 (Codex attack on PR 118): "A result from another tree never counts." After a check there passed, one more look
// reads the tree its folder holds, so a pass on code another run put there meanwhile is a failure. `check.tree`: the tree
// the sync sent. Not the same ssh line: in "a || b && look" the look is skipped when a passes.
const TREE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
export function treeHeld(check, r, held, changed = []) {
  if (held === check.tree && !changed.length) return r;
  if (held === check.tree) return { ...r, code: 1, out: `NOT COUNTED: this check changed files of the code in the folder there (${changed.slice(0, 3).join(', ')}${changed.length > 3 ? ` and ${changed.length - 3} more` : ''}), so its pass is not for the code that was sent: commit what it writes, or keep it out of git\n${r.out || ''}` };
  return { ...r, code: 1, out: `NOT COUNTED: the code in the folder there ${held ? `changed while this check ran (tree ${held.slice(0, 12)}` : 'could not be read after this check (no tree'}, ${check.tree.slice(0, 12)} was sent): run pre-review again\n${r.out || ''}` };
}
async function runOne(check) {
  const r = await runThere(check);
  if (!check.remote || check.notRun || !check.tree || r.code !== 0) return r;
  const cd = /(?:^|&& )(cd (?:\/d (?:"[^"]*"|[^\s"&]+)|'[^']*')) && /.exec(String(check.args[check.args.length - 1]));
  if (!cd) return treeHeld(check, r, '');
  // A tracked file the check itself changed there counts too, as evidence.mjs reads it: the pass is not for this code.
  const look = await startCheck({ ...check, args: [...check.args.slice(0, -1), `${cd[1]} && git rev-parse HEAD: && git diff HEAD --name-only`] });
  const said = String(look.out || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^warning: /.test(l)), at = said.findIndex((l) => TREE.test(l));
  return treeHeld(check, r, look.code === 0 && at >= 0 ? said[at] : '', at >= 0 ? said.slice(at + 1) : []);
}
async function runThere(check) {
  const line = check.remote && !check.notRun ? String(check.args[check.args.length - 1]) : '';
  if (!/(?:^|&& )cd \/d /.test(line)) return startCheck(check);
  const there = await bashThere(line, { ssh: check.cmd, head: check.args.slice(0, -1), cwd: check.cwd });
  if (there.lost || there.why) return { ...check, code: there.lost ? 255 : 1, out: there.why || `no answer (${there.lost})`, ms: 0 };
  // 2026-12-20 (owner, 1.6.4 item 8): the check runs there with its whole process tree at above-normal priority
  // (raised-run.mjs on a Windows second PC); the check's own name, key and record are unchanged.
  const raised = check.raise ? raisedLine(there.line, check.raise) : there.line;
  const r = await startCheck(raised === line ? check : { ...check, args: [...check.args.slice(0, -1), raised] });
  // Too long for cmd.exe once wrapped: it ran at normal priority, and its output says so.
  return check.raise && raised === there.line && raisedTool(check.raise.project) ? { ...r, out: `PRIORITY: normal, the line is too long to be raised\n${r.out}` } : r;
}
function startCheck(check) {
  return new Promise(resolve => {
    const started = Date.now();
    let out = '';
    let child;
    // A check that could not run is a failed check with its reason, never a missing line.
    if (check.notRun) { resolve({ ...check, code: 1, out: check.notRun, ms: 0 }); return; }
    // `shell`: a build command named in the setting (npm, dotnet) runs as the project's own shell runs it.
    // 2026-12-12 (owner, PR 110: the npm spawn bug on Windows): a check with no shell starts a .cmd or .bat through cmd.exe
    // there (win-command.mjs); an .exe, a shell line and every other platform start as before.
    // 2026-12-13 (Codex re-check r2, PR 110 F10): on Windows cmd.exe dropped a ^ and expanded %VAR% of a named build. A
    // build line with no shell operator starts with no shell, its words literal (win-command.mjs lineCommand); a line with
    // an operator (`a && b`), and every other platform, still goes to the shell as written.
    // 2026-12-13 (Codex re-check r2, PR 110 F8): a line cmd.exe must read as written, with a ^ or % it would change, is a
    // setup stop that names the word (win-command.mjs lineStop); it never starts.
    const stop = check.shell && !(check.args && check.args.length) ? lineStop(check.cmd) : '';
    if (stop) { resolve({ ...check, code: 1, out: stop, ms: 0 }); return; }
    const plain = check.shell && !(check.args && check.args.length) ? lineCommand(check.cmd, { cwd: check.cwd }) : null;
    const options = { cwd: plain ? plain.cwd : check.cwd, windowsHide: true, shell: Boolean(check.shell) && !plain, ...(check.remote ? { timeout: REMOTE_CHECK_MS } : {}) };
    // 2026-12-17 (owner, item 1 after 1.6.0): on Windows each check starts in a job box (win-job.mjs): what it leaves
    // behind ends with it, and a time limit that ends the box's wrapper ends the whole box. A shell line is the program
    // and its words joined by spaces, as Node joins them for a shell.
    try { child = check.shell && !plain ? spawnLineInJob([check.cmd, ...(check.args || [])].join(' '), options) : spawnInJob(plain ? plain.argv : [check.cmd, ...(check.args || [])], options); }
    catch (e) { resolve({ ...check, code: -1, out: String(e.message), ms: 0 }); return; }
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    child.on('error', e => resolve({ ...check, code: -1, out: out + String(e.message), ms: Date.now() - started }));
    child.on('close', code => resolve({ ...check, code, out, ms: Date.now() - started }));
  });
}

// 2026-11-12 (audit C14): a failing check showed only its last 12 lines, so a ✗ or GAP line above them was
// lost. Every line that names a problem is shown, plus the last 12 lines, each once, in their own order.
const PROBLEM = /^(?:✗|GAP|BUG|UNTAGGED|UNPROVEN|NOT PROVEN|NO EVIDENCE|NOT RUN|NOT COUNTED|OPEN)/;
export function failureLines(text) {
  const keep = new Set(text.flatMap((l, i) => (PROBLEM.test(l.trim()) ? [i] : [])));
  for (let i = Math.max(0, text.length - 12); i < text.length; i++) keep.add(i);
  return [...keep].sort((a, b) => a - b).map(i => text[i]);
}

// The checks that can be slow or run on the test machine: lint, the type check, the formatter (2026-11-25) and the build
// (2026-12-06). Every other check is cheap and runs first.
export const isHeavyCheck = (c) => Boolean(c && (c.remote || /^(?:lint|types|format|build)\b/.test(String(c.name))));

// The open places a places check printed (`OPEN: P<n> · …`), as `P3..P9` when they run on, else `P3, P5`; '' for none.
export function openPlaces(text) {
  const ns = [...new Set([...String(text || '').matchAll(/^\s*OPEN: P(\d+)\b/gm)].map((m) => Number(m[1])))].sort((a, b) => a - b);
  if (!ns.length) return '';
  if (ns.length === 1) return `P${ns[0]}`;
  return ns.every((v, i) => i === 0 || v === ns[i - 1] + 1) ? `P${ns[0]}..P${ns[ns.length - 1]}` : ns.map((v) => `P${v}`).join(', ');
}

/** The names the current plan was sized with (its saved size record, on a split task the PR's own); [] when none is known. */
function plannedNames(notes) {
  try {
    const split = notes ? splitOf(notes) : null, rec = planRecord(notes, split ? split.current : 0);
    return rec && Array.isArray(rec.names) ? rec.names.filter((x) => typeof x === 'string' && x.trim()) : [];
  } catch { return []; }
}

// One `FIX <check>:` line per failed check, with the command that fixes it (2026-11-25, owner: "one run names every
// failure, each with the exact command that fixes it"). A check that did not run because one above failed gets none.
export function fixLines(results, { repo = '<repo>', base = '<base>', notes = '<notes>' } = {}) {
  const gate = here.replace(/\\/g, '/'), n = (f) => `${String(notes || '<notes>').replace(/\\/g, '/')}/${f}`;
  // 2026-12-09 (the Big walk of the follow-up to PR #100): a Windows path is written with slashes, and quoted for bash with
  // single quotes. The printed `--repo C:\Users\...` lost every backslash in Git Bash, so the printed fix could not run.
  // Review by Codex (2026-12-09, note 12): every sign bash reads as its own ( ) & ; | < > * ? [ ] ! # quotes the path too:
  // only the safe signs stay bare, as notes.mjs quote does. A <placeholder> of this line stays as it is.
  const q = (s) => { const v = String(s).replace(/\\/g, '/'); return /^[A-Za-z0-9_\/.:=,@%+~-]+$/.test(v.replace(/<[\w -]+>/g, '')) ? v : `'${v.replace(/'/g, `'\\''`)}'`; };
  const out = [];
  for (const r of results || []) {
    if (!r || r.code === 0) continue;
    const text = String(r.out || '') + ' ' + String(r.notRun || '');
    const name = String(r.name);
    let fix;
    if (name === 'commits') fix = `make one commit: git reset --soft $(git merge-base ${q(base)} HEAD) && git commit -m "<type(scope): what>"`;
    // 2026-12-08 (C4): the open places by number, so the line names what to close before the slow checks can start.
    else if (name === 'places' && openPlaces(text) && !/search it with places\.mjs --names/.test(text)) {
      fix = `${openPlaces(text)} open — close them, then run again: node ${q(gate + '/places.mjs')} --close ${q(n('places.md'))} --set "P<n>=C<k>" (or "P<n>=none: <why>")`;
    }
    else if (name === 'places') fix = /not on the places list/.test(text)
      ? `add the changed code's places: node ${q(gate + '/places.mjs')} --refresh ${q(n('places.md'))} --repo ${q(repo)} --add-changed --base ${q(base)}; then open and close each OPEN place: node ${q(gate + '/places.mjs')} --close ${q(n('places.md'))} --set "P<n>=C<k>" (or "P<n>=none: <why>")`
      : `open each OPEN place above, then close it: node ${q(gate + '/places.mjs')} --close ${q(n('places.md'))} --set "P<n>=C<k>" (or "P<n>=none: <why>")`;
    else if (name === 'siblings') fix = `give each S and J line its outcome in ${q(n('siblings.md'))}: → P<n>, → none: <reason>, → reuse or → not: <why>`;
    else if (name === 'ticket lines') fix = 'each T line named above needs a test that quotes it, in its name or a comment above it';
    else if (name === 'check lines') fix = `add a check line for each T line named above to ${q(n('check.md'))}`;
    else if (name === 'test labels') fix = 'tag each test named above with its check line, [Cn], in its title';
    else if (name === 'test asserts') fix = /NOT PROVEN TEST|no evidence/.test(text)
      ? 'a new or changed test has no proof yet: run the proof first (sanad.mjs next prints it), then this check again'
      : 'fix each test named above';
    else if (name === 'break plan') {
      // 2026-12-09 (the Big walk): a break whose line the fix changed matches 0 times. The printed `add` made a second break
      // and left the old one, so the check failed again for ever: the break of that test is rewritten in place (replace).
      // Review by Codex (2026-12-09, note 11): a file name may hold a space (`src/order totals.mjs`).
      const stale = [...text.matchAll(/break "([^"]+)" matches \d+ time\(s\) in (.+?); it must match exactly once/g)];
      fix = /no test command/.test(text)
        ? `name the test command: node ${q(gate + '/sanad.mjs')} start --repo ${q(repo)} --notes ${q(notes)} --side <name> [--cwd <dir>] -- <test command>`
        : stale.length
          ? `rewrite each break named above in place, on the code as it is now (add would keep the old one): ${stale.map(([, title, file]) => `node ${q(gate + '/breaks.mjs')} replace --breaks ${q(n('breaks.json'))} --repo ${q(repo)} --file ${q(file)} --line <n> --put-file <file> --must-fail ${q(title)}`).join(' ; ')}${/BREAK [A-Z]+ ✗|UNPROVEN ✗/.test(text) ? '; and correct each other break named above as its own line says' : ''}`
          : `make each break named above again on the code as it is now: node ${q(gate + '/breaks.mjs')} add --breaks ${q(n('breaks.json'))} --repo ${q(repo)} --file <f> --line <n> --put-file <file> --must-fail <words of a test title>`;
    }
    // 2026-12-12 (PR 2 item 5, D5): no question in the middle of a task. A size that grew is sized up, the safe default
    // (sanad.mjs size --up needs no owner's words), and the choice goes on the end list; the owner is not asked here.
    else if (name === 'size') {
      const grew = /SIZE GREW: (\w+) → (\w+)/.exec(text);
      const to = grew ? grew[2] : '<the new size>', from = grew ? grew[1] : '<the saved size>';
      // 2026-12-22 (second read of 1.6.5, a size up that lost its risk reviewer): the plan's names go with the command: without
      // them the size check reads no named function, and the risks the plan's look had found were gone from the record.
      const planned = plannedNames(notes);
      fix = `do not stop to ask: size up, the safe default: node ${q(gate + '/sanad.mjs')} size --repo ${q(repo)} --notes ${q(notes)} --files <the planned files> --up ${to} --fact "<the fact the size check missed>" --names ${planned.length ? q(planned.join(',')) : '<the planned names>'}; add before review what the larger size needs (the SIZE GREW line); record it for the end list: node ${q(gate + '/notes.mjs')} decide --kind mine --words "sized up ${from} → ${to}" --why "<what grew>" --notes ${q(notes)}`;
    }
    // One job over the line is kept as one job and saved in preReview (oneJobView); a failure left here is no question either.
    else if (name === 'one job') fix = 'fix what the lines above name; over the line is never asked in the middle of the task: it is kept as one job and saved for the end list';
    else fix = 'fix what the lines above name';
    out.push(`FIX ${name}: ${fix}`);
  }
  return out;
}

// Every check at once, results in plan order. A check with `after` starts when the named check (planned before
// it) has ended (2026-11-14: siblings reads the list the places check rewrites). `run`: tests only.
export function runChecks(checks, run = runOne) {
  const running = new Map();
  return Promise.all(checks.map(c => {
    const first = c.after && checks.find(o => o.name === c.after && running.has(o));
    const p = first ? running.get(first).then(() => run(c)) : run(c);
    running.set(c, p);
    return p;
  }));
}

// 2026-12-12 (PR 2 review, F2: "pre-review's build ran without this PC's lock"): a build that runs on this PC is a heavy
// job (D1). It holds this PC alone (test-machine-lock.mjs THIS_PC) while it runs: it waits while a proof or a test run
// holds this PC, and they wait for it; what it starts inherits the hold. Lint, the type check and the formatter stay free
// (each reads a few changed files; none builds or runs tests). pre-review runs no tests: the break plan check runs no copy
// and no test. A check on the test machine (ssh) builds there, not here, and takes no lock here.
export const holdsThisPc = (c) => Boolean(c && !c.remote && !c.notRun && c.cmd !== 'ssh' && /^build\b/.test(String(c.name)));
export async function runOnThisPc(c, run, { say = () => {}, waitMs, stepMs, hold = holdTestMachine, held = null } = {}) {
  if (!holdsThisPc(c)) return run(c);
  const free = await hold(THIS_PC, 'check', `pre-review ${c.name}`, { alone: true, say, ...(waitMs === undefined ? {} : { waitMs }), ...(stepMs === undefined ? {} : { stepMs }) });
  if (!free) return { ...c, code: 1, out: `NOT RUN: this PC stayed busy with another heavy job (a proof or a test run), so the ${c.name} did not run; run pre-review again when that job ends.`, ms: 0 };
  try { return await run(buildWorkers(c, held, say)); } finally { free(); }
}

// 2026-12-16 (Codex review PR 113, family 12, C2): the held line promised the build a worker count, and none was handed.
// A build here gets the hold's count (`held.workers`: macOS, a hold that could not be set, or under the memory floor)
// through cores.mjs workerArgs, which adds one only where the command names none (round 2: a count it names is its own,
// never changed). Only a plain argv is edited (a line with no shell operator, which runOne starts with no shell on
// Windows: win-command.mjs lineCommand); a shell line is run as written, and one line says it is not limited by count.
export function buildWorkers(c, held, say = () => {}) {
  if (!held || !held.workers || !holdsThisPc(c)) return c;
  const plain = c.shell ? (c.args && c.args.length ? null : lineCommand(c.cmd, { cwd: c.cwd })) : { argv: [c.cmd, ...(c.args || [])], cwd: c.cwd };
  if (!plain) {
    const only = held.held === 'cannot' ? 'no core hold either (it could not be set)' : process.platform === 'darwin' ? 'background priority only' : 'the core hold only';
    say(`CORES: ${c.name} is a shell line: it takes no worker count Sanad knows; ${only}`);
    return c;
  }
  const plan = workerArgs(plain.argv, held.workers, { held: held.held });
  say(plan.line);
  return plan.flag ? { ...c, cmd: plan.argv[0], args: plan.argv.slice(1), cwd: plain.cwd, shell: false } : c;
}

// One result as its printed lines: the ✓ or ✗ line, then what it shows.
// The whole output of a failed check, in Sanad's state folder (never the repository), and the short lines shown for it.
export const CHECK_LOGS = () => path.join(process.env.SANAD_STATE_DIR || path.join(os.homedir(), '.claude', 'state'), 'pre-review-logs');
export function longFailure(name, text) {
  let log = '';
  try {
    fs.mkdirSync(CHECK_LOGS(), { recursive: true });
    log = path.join(CHECK_LOGS(), `${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}-${String(name).replace(/[^\w.-]+/g, '-').slice(0, 60)}.log`);
    fs.writeFileSync(log, text.join('\n') + '\n');
  } catch { return ['(no log: the state folder could not be written, so the whole output is here)', ...text]; }
  // One list in the output's own order, at most FIRST_FAILS lines: the problem lines and the runner's failing lines together.
  return shortSummary(text.join('\n'), { failed: true, also: PROBLEM, log: log.replace(/\\/g, '/') });
}
export function resultLines(r) {
  const when = r.cached ? new Date(r.cached.at).toTimeString().slice(0, 5) : '';
  const lines = [`  ${r.code === 0 ? '✓' : '✗'} ${r.name}${r.notRun ? ' — NOT RUN' : r.cached ? ` (same code: passed at ${when})` : ` (${(r.ms / 1000).toFixed(1)} s)`}`];
  const text = String(r.out || '').replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/).filter(l => l.trim());
  // 2026-12-20 (owner, 1.6.4 item 1): "Test, build and remote-run output goes to a log file; only a short summary comes back
  // (counts, first failures, log path)." A failed check's output of more than SHORT_LINES lines (a build, lint, types) goes
  // whole to a log in Sanad's state folder; the screen gets its first problem lines, the runner's totals, its first
  // failing lines and the log's path. A short output, and Sanad's own checks (its tools in this folder and the mechanical
  // check: their lines are the findings to fix; failureLines), are shown as they are. Which rule wins: this one over
  // "every line that names a problem, plus the last 12" (2026-11-12, audit C14) for a long output of a project's tool.
  const own = r.name === 'mechanical' || (Array.isArray(r.args) && typeof r.args[0] === 'string' && path.dirname(path.resolve(r.args[0])) === here);
  if (r.code !== 0 && !own && text.length > SHORT_LINES) lines.push(...longFailure(r.name, text).map(l => '      ' + l));
  // A project tool's short output is shown whole: its last 12 lines alone lost a compiler error above them (2026-12-20).
  else if (r.code !== 0) lines.push(...(own ? failureLines(text) : text).map(l => '      ' + l));
  // The project check's GAP and NOTE lines are leads for the review: shown also when it passes (2026-11-12).
  else if (r.show) lines.push(...text.filter(l => /^(?:SIZE|SIZE GREW|ONE JOB DECIDED|MECHANICAL|GAP|NOTE|PLACES|WIDE|SIBLINGS|  callers|  roles|EVIDENCE SKIPPED|NOT PROVEN TEST|NO EVIDENCE|  → the missing-run-evidence)/.test(l)).map(l => '      ' + l.trim()));
  // 1.6.4 item 8: a check that passed at normal priority says so (second read of PR 118).
  else lines.push(...text.filter(l => /^PRIORITY: normal/.test(l)).map(l => '      ' + l.trim()));
  return lines;
}

// True when the lane switch `sanad.testsOnlyLane` is on and size-check says the change is tests only.
// The size is only asked when the switch is on. A failed size answer means false: the full check runs.
export function testsOnlyLane(repo, base) {
  if (git(repo, ['config', '--get', 'sanad.testsOnlyLane']).toLowerCase() !== 'true') return false;
  try { return sizeTask({ repo, base }).testsOnly === true; } catch { return false; }
}

// 2026-11-19: the size check answers as data (--json). The text shown is made here, as size-check prints it, and
// `callersText` holds the row of every changed function (allCallers), not only the printed, capped rows. An
// answer that is not that data (an error text, a fake check in a test) is kept as it is.
function sizeView(r, was) {
  let j = null;
  try { j = JSON.parse(String(r.out || '').trim()); } catch { return r; }
  if (!j || typeof j !== 'object' || !j.size || !j.signals || !Array.isArray(j.callers)) return r;
  try {
    const all = Array.isArray(j.allCallers) ? j.allCallers : null;
    return { ...r, out: formatSize(j, was), callersText: formatSize({ ...j, callers: all || j.callers, moreSymbols: all ? 0 : j.moreSymbols }, ''), json: j };
  } catch { return r; }
}

// 2026-12-12 (PR 2 item 5, D5: "no question in the middle of a task; questions come at the plan stop only"): a change over
// the one-job line is not asked here. It is kept as one job, the safe default (a split can still be asked for at the push
// approval, which stops for the owner anyway), and that choice is saved once as the builder's decision (kind mine) in the
// notes folder, so the PR text and the end list show it. The check then passes with one ONE JOB DECIDED line. Any other
// failure of one-job.mjs (a usage error, no branch) is kept as it is. `notes`: the task's notes folder, or ''.
export const ONE_JOB_WORDS = `kept as one job: over the one-job line (about ${ONE_JOB_LINES} logic lines or ${ONE_JOB_FILES} code files)`;
const MINE_SOURCE = 'the builder (not the owner)';   // notes.mjs MINE_SOURCE: the same words, not loaded here
export async function oneJobView(r, notes = '') {
  const out = String((r && r.out) || '');
  const over = r && r.code === 1 && !r.notRun ? /^ONE JOB: (.+?), over about \d+ lines or \d+ files\./m.exec(out) : null;
  if (!over) return r;
  const why = `${over[1]}, found after the plan stop: not asked in the middle of the task; the owner can still say "split it" at the push approval`;
  let saved = '';
  if (notes) {
    try {
      const store = await import('./notes-dir.mjs');
      const had = store.readDecisions(notes).find((d) => d && d.kind === 'mine' && d.words === ONE_JOB_WORDS);
      saved = had ? had.id : String(store.addDecision(notes, { kind: 'mine', question: why, why, words: ONE_JOB_WORDS, source: MINE_SOURCE, notes: [] }).id || '');
    } catch { saved = ''; }
  }
  const gate = here.replace(/\\/g, '/');
  const quote = (s) => { const v = String(s).replace(/\\/g, '/'); return /^[A-Za-z0-9_\/.:=,@%+~-]+$/.test(v) ? v : `'${v.replace(/'/g, `'\\''`)}'`; };
  const tail = saved
    ? `saved as decision ${saved} (the builder's, not the owner's) for the end list and the PR text`
    : `record it for the end list: node ${quote(gate + '/notes.mjs')} decide --kind mine --words "${ONE_JOB_WORDS}" --why "${over[1]}" --notes ${notes ? quote(notes) : '<notes>'}`;
  return { ...r, code: 0, out: `ONE JOB DECIDED: ${over[1]} — over the one-job line, not asked in the middle of the task: kept as one job (the safe default); ${tail}` };
}

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// opts.sync: tests only (in place of the real sync to the test machine). opts.noCache: run every check.
// opts.print: called with each check's lines when that check ends, then with the summary (the command line passes
// it; without it nothing is printed). The text given back keeps its shape: the summary, then the plan's order.
// 2026-12-21 (owner, 1.6.5 item 5): "with a clean tree and more than one commit since the base, pre-review makes the one
// commit itself with the function push-check uses (same tree, first message), prints one line and goes on; when that
// function declines, today's failure stays." A run lost to the commit count, a squash by hand and a second run are one
// run now. sanad.mjs makeOneCommit keeps every guard of push-check: a clean work tree, the branch no production or
// integration branch, origin the one push place, nothing another remote has, only the commits above origin's copy of the
// branch (nothing pushed is rewritten), no merge commit, the same tree, the oldest commit's message, the branch moved only
// from the tip it read, the old tip kept under refs/sanad/before-one-commit/<branch>. Only a whole run folds (a `--part`
// run has no commits check, and may run in the background beside the author). Returns the one line to print, or ''.
export async function oneCommitFirst(opts) {
  if (opts.part || !opts.base) return '';
  const since = commitsSince(opts.repo, opts.base);
  if (!since || since.commits.length < 2) return '';
  const top = git(opts.repo, ['rev-parse', '--show-toplevel']);
  const branch = git(top, ['symbolic-ref', '--short', '-q', 'HEAD']);
  if (!top || !branch) return `PRE-REVIEW: one commit — left as it is: no branch is checked out`;
  // 2026-12-21 (Codex review of 1.6.5, B1): `opts.makeOneCommit` — the round hands it in (sanad.mjs SELF): run from
  // `sanad.mjs round`, an import of sanad.mjs here waited on that module's own top-level await, and the round ended with
  // exit 13 before any check. A whole pre-review run (its own process) imports it.
  let make = typeof opts.makeOneCommit === 'function' ? opts.makeOneCommit : null, integ = '';
  try {
    if (!make) ({ makeOneCommit: make } = await import('./sanad.mjs'));
    integ = (await import('./integration.mjs')).integrationOf(top).branch;
  } catch (e) { return `PRE-REVIEW: one commit — left as it is: the one-commit tool could not be loaded (${String(e && e.message).split('\n')[0]})`; }
  // The one commit's base is the merge base with origin/<the integration branch> (makeOneCommit, as push-check). A task whose
  // base is another branch (a stacked branch) would fold that branch's commits too: such a run folds nothing. This run's
  // base is weighed here; makeOneCommit weighs the base the task saved (`notes`, else this work tree's task).
  const integBase = integ ? git(top, ['merge-base', `refs/remotes/origin/${integ}`, 'HEAD']) : '';
  if (integ && integBase !== since.from) return `PRE-REVIEW: one commit — left as it is: the task's base ${opts.base} is not where it leaves origin/${integ}, so the one commit's base is not certain`;
  const r = make(top, { branch, remote: 'origin', head: git(top, ['rev-parse', 'HEAD']), ready: () => true, by: 'pre-review', notes: opts.notes || '' });
  return r.lines.map((l, i) => (i ? l.replace(/^PRE-REVIEW: /, '') : l)).join('; ');
}

export async function preReview(opts) {
  const say = typeof opts.print === 'function' ? opts.print : () => {};
  const label = (opts.beforeProof ? 'PRE-REVIEW (before the proof)' : 'PRE-REVIEW') + (opts.part ? ` (part: ${opts.part})` : '');
  // 2026-11-19: another session's folder sat untracked in the repository, and one check read its 1,498 files for
  // 852 s. That is one failed check now, before any other check starts.
  const began = Date.now();
  // Before anything is read (the tree, HEAD, the cache keys): the task's commits become one commit (oneCommitFirst).
  const folded = await oneCommitFirst(opts);
  if (folded) say(folded);
  const set = changeSet(opts.repo, opts.base);
  if (set.foreign.length) {
    const block = resultLines({ name: 'changed files', code: 1, out: foreignLine(set), ms: Date.now() - began });
    const summary = `${label}: 0 of 1 checks passed · ${opts.repo}`;
    say(block.join('\n')); say(summary);
    rememberRunTime(opts.repo, began, false);
    return { ok: false, text: [summary, ...block].join('\n') };
  }
  // The list files as they are before the checks are chosen (re-check 3: a break list that appeared after the plan was
  // made, but before this read, got a pass with no break plan check). The same for the code (its tree).
  const startInputs = opts.beforeProof && !opts.part && opts.notes ? notesInputs(BEFORE_PROOF_FILES.filter((n) => n !== 'places.md').map((n) => path.join(opts.notes, n))) : '';
  const firstTree = opts.beforeProof && !opts.part && opts.notes ? workTree(opts.repo) : '';
  const firstHead = firstTree ? git(opts.repo, ['rev-parse', 'HEAD']) : '';
  // The base as a commit, read before the checks (last check, 2026-11-23: a base that moved during the run was saved).
  const baseAt = () => (opts.base ? git(opts.repo, ['rev-parse', '--verify', '--quiet', String(opts.base) + '^{commit}']) : '');
  const firstBase = firstTree ? baseAt() : '';
  // The whole run's start, for its record (batch b task 1): the code, HEAD, base and list files before any check runs.
  const fullStart = !opts.beforeProof && !opts.part && opts.notes
    ? { tree: workTree(opts.repo), head: git(opts.repo, ['rev-parse', 'HEAD']), base: baseAt(), inputs: notesInputs(BEFORE_PROOF_FILES.filter((n) => n !== 'places.md').map((n) => path.join(opts.notes, n))) }
    : { tree: '' };
  let placesChecked = null;
  // Off there for a reason of its own (no setup, a file that is never sent): every check runs here, and its line is out.
  if (opts.remote === undefined && readySecondPc) {
    let pc = { why: 'no-setup' };
    try { pc = await readySecondPc(opts.repo, { notes: opts.notes && fs.existsSync(path.join(opts.notes, 'task.json')) ? opts.notes : undefined, say }); } catch (e) { say(faultLine(e)); }
    if (pc.why === 'no-setup') opts = { ...opts, remote: null };
  }
  const { files, checks, remote, skipped, placesOwed, siblingsOwed, smallBreaks } = planChecks({ ...opts, set });
  const smallLine = smallBreaks ? `  NO BREAK PLAN: breaks.json is not read — ${SMALL_ADVICE}` : '';
  if (smallLine) say(smallLine);
  // Checks that passed on this exact code before are read, not run (pre-review-cache.mjs).
  const ident = opts.noCache ? null : runIdentity(opts.repo, opts.base);
  // Read whenever a check may run on the second PC: the sync's tree is compared with it, also with --no-cache or --part.
  const startTree = ident ? ident.tree : (remote || (opts.beforeProof && !opts.part) ? workTree(opts.repo) : '');
  for (const c of checks) {
    c.key = keyOf(c, ident, opts.notes);
    const hit = lookup(c.key);
    if (hit) c.cached = hit;
  }
  // The sync to the test machine runs once, when the first check that needs it starts.
  let synced = '', syncing = null;
  const syncOnce = () => {
    if (!syncing) {
      syncing = Promise.resolve().then(() => (opts.sync || syncRemote)(opts.repo, remote, say, opts.place)).then(sync => {
        // The code changed after this run began: a pass there (or here) would be kept for code no check read.
        if (sync.ok && sync.tree && startTree && sync.tree !== startTree) return { ok: false, moved: true, text: `the code changed after pre-review began (tree ${String(sync.tree).slice(0, 12)} there, ${startTree.slice(0, 12)} at the start): run pre-review again` };
        if (sync.ok) { synced = `  (lint, types, format and build run on ${remote.host}, on this folder's code${sync.tree ? ', tree ' + String(sync.tree).slice(0, 12) : ''})`; say(synced); }
        return sync;
      });
    }
    return syncing;
  };
  // 2026-12-06 (owner: "if the other PC does not answer, the work runs here as today, with one line that says so"): a
  // check whose tools are here runs here when the test machine cannot be used, or its clone lacks the tool. Each reason
  // is one line, said once.
  const hereLines = [];
  const tellHere = (why) => {
    const line = `  HERE: ${why}; the checks whose tools are on this PC run here`;
    if (!hereLines.includes(line)) { hereLines.push(line); say(line); }
  };
  // 2026-12-09 (owner: "One PC is the default and must stay usable"): a check that runs on this PC first holds this run
  // to the core limit (cores.mjs; its children inherit it). `here`: it runs here because the other PC could not be used.
  // With another PC set and answering, nothing changes. Said once.
  let held = null;
  const hold = (here) => {
    if (held && (held.held !== 'none' || !here)) return;
    held = (opts.hold || holdToLimit)({ cwd: opts.repo, here, host: remote ? remote.host : '' });
    const line = heldLine(held, 'pre-review');
    if (line) say('  ' + line);
  };
  // Round 4 (r4): a check that moves here after the second PC was chosen first waits for room here, as any run (waitHere,
  // once per run; a placement that already chose this PC checked it). `here`: how many ran here and the first reason.
  let room = null;
  const here = { runs: 0, why: '' };
  const runHere = async (c, why) => {
    room ||= syncing.then((s) => (s.roomChecked ? '' : (opts.waitHere || waitHere)({ why, cwd: opts.repo, say: (l) => say('  ' + l) })));
    const stop = await room;
    if (stop) return { ...c, name: c.local.name, notRun: stop, code: 1, out: `NOT RUN: ${stop}`, ms: 0, ranHere: true };
    here.runs++; here.why ||= why;
    tellHere(why);
    hold(true);
    const l = { ...c.local };
    const r = await inTurn(l, () => exec(l));
    // Not kept: the kept answer would be read later under the test machine's name (review, 2026-12-06).
    return { ...r, key: c.key, name: c.local.name, ranHere: true };
  };
  // A build here holds this PC alone while it runs (runOnThisPc, F2); every other check runs as it is.
  const exec = (c) => runOnThisPc(c, opts.run || runOne, { say: (l) => say('  ' + l), held });
  // A check with `serial` waits for its turn: one at a time per name, across runs (at most 10 minutes, then it
  // runs: a waiting check is never a lost check).
  const inTurn = async (c, work) => {
    if (!c.serial || c.notRun) return work();
    for (let tries = 0; tries < TURN_WAIT_MS / 250 && !claim(c.serial); tries++) await sleep(250);
    try { return await work(); } finally { release(c.serial); }
  };
  const fresh = async (c) => {
    if (c.remote) {
      const sync = await syncOnce();
      // A stand-in sync (opts.sync) may give no `down`: its own line decides, as remote-sync.sh's does.
      const down = sync.down ?? /^(?:REMOTE-DOWN|NO-REMOTE)\b/.test(String(sync.text || ''));
      if (!sync.ok && c.local && !sync.moved && !sync.stop && down) return runHere(c, `${remote.host} could not be used (${sync.text})`);
      // 1.6.4 item 2: a copy that failed or differs stops this check with one line; it never runs on other code.
      if (!sync.ok) c.notRun = down || sync.moved || sync.stop ?`not run on ${remote.host}: ${sync.text}` : `not run: the copy to ${remote.host} failed or differs, so this check did not start there or here (${sync.text})`;
      // 2026-12-22 (third review of 1.6.5): after a stand-in sync a test's check went to the real ssh of this PC.
      else if (!opts.run && realSshInTest({ ssh: c.cmd })) c.notRun = `not run on ${remote.host}: a test run never reaches the real second PC`;
      else {
        if (sync.via) c.args = ['-o', 'HostName=' + sync.via, ...c.args];
        if (sync.tree) c.tree = String(sync.tree);
      }
    } else if (!c.notRun) hold(false);
    const r = await inTurn(c, () => exec(c));
    // 2026-12-22 (owner, 1.6.5: "Write the machine's address nowhere"): ssh's own messages name the address it went to.
    if (c.remote && r && r.code !== 0 && r.out) r.out = withoutAddress(r.out, remote.host, savedAddresses(opts.repo));
    // 1.6.4 item 3: only a lost connection (ssh's own 255) moves a check here; a folder there with no packages fails the
    // check with its line, so no package install and no check runs on this PC while the second PC answers.
    const lost = c.remote && c.local && !c.notRun ? lostThere(r, c.kind) : '';
    if (lost && r.code !== 255) return { ...r, code: r.code || 1, out: `NOT RUN HERE: ${remote.host}: ${lost}; the second PC answers, so this check does not move to this PC\n${r.out || ''}` };
    // 2026-12-20 (Codex attack on PR 118): a command may itself end with 255. While the second PC answers, this is that
    // check's own failure (or a connection that came back): it stays a failure, and nothing runs here.
    if (lost && (opts.answers || (opts.run ? () => false : answersNow))(c)) return { ...r, out: `NOT RUN HERE: ${remote.host}: the check ended with 255, and the second PC answers, so this check does not move to this PC\n${r.out || ''}` };
    return lost ? runHere(c, `${remote.host}: ${lost}`) : r;
  };
  // One check: read when it is kept, else run, and kept at once when it passed. A check that another run has on
  // this very code right now is not started a second time: this run waits for it and reads its answer. When that
  // run ended with no kept pass (it failed, or it was stopped), this run runs the check itself.
  const one = async (c) => {
    if (c.cached) return { ...c, code: 0, out: c.cached.out, ms: 0 };
    if (!c.key || c.notRun) return fresh(c);
    for (let tries = 0; ; tries++) {
      if (tries > 2 || claim(c.key)) {
        try {
          // Another run may have finished between our lookup and our lock: read again before starting.
          const late = lookup(c.key);
          if (late) return { ...c, cached: late, code: 0, out: late.out, ms: 0 };
          // 2026-12-16 (Codex re-check PR 113, family 23): a key that changed while the check ran (a split.json saved or
          // removed beside its files) keeps nothing: the pass belongs to neither key. The args before the run's own edit.
          const args = c.args;
          const r = await fresh(c); if (!r.ranHere && keyOf({ ...c, args }, ident, opts.notes) === c.key) remember([r]); return r;
        }
        finally { release(c.key); }
      }
      while (runningNow(c.key)) await sleep(250);
      const hit = lookup(c.key);
      if (hit) return { ...c, cached: hit, code: 0, out: hit.out, ms: 0 };
      await sleep(50);
    }
  };
  // 2026-11-18 (audit): every changed function that has callers is searched on the list, or the places check fails.
  // 2026-11-19: the names that are missing are added to the list here (writePlaces), so their places show as open;
  // the author no longer adds each by hand. The places check then runs once more on the new list, and fails.
  const withCallers = async (listed, size, check) => {
    if (!opts.places || !size || listed.notRun) return listed;
    let names = [];
    try { const m = /^Names: (.*)$/m.exec(fs.readFileSync(opts.places, 'utf8')); names = m ? m[1].split(',').map(s => s.trim()).filter(Boolean) : []; } catch { /* the places check says so */ }
    const { names: missing, more, unreadable } = names.length ? unsearchedCallers(size.callersText || size.out, names, { repo: opts.repo, changed: files }) : { names: [], more: 0, unreadable: [] };
    if (missing.length) {
      // All at once; when the list refuses one name (too wide, or no hit), each alone, so the others still join.
      let added = [];
      try {
        const { writePlaces, changedNames } = await import('./places.mjs');
        let called = {};
        try { called = changedNames(opts.repo, opts.base).called || {}; } catch { /* the plain word search */ }
        // 2026-12-23 (last read of 1.6.5): these names come from the changed code, and the list says so (places.mjs `found`).
        try { writePlaces({ repo: opts.repo, names: missing, out: opts.places, called, found: { names: missing } }); added = [...missing]; }
        catch {
          for (const n of missing) { try { writePlaces({ repo: opts.repo, names: [n], out: opts.places, called, found: { names: [n] } }); added.push(n); } catch { /* named below, for the author */ } }
        }
      } catch { /* the list tool cannot be loaded: every name is named below */ }
      if (added.length) {
        const again = await exec(check);
        listed = { ...again, ms: (listed.ms || 0) + (again.ms || 0) };
      }
      listed.code = 1;
      listed.out = String(listed.out || '') + '\n' + missing.map(n => `OPEN: ${n} — changed, not on the places list: it has callers; ${added.includes(n) ? 'it is added to the list now, close each of its places' : `search it with places.mjs --names ${n} and close each place`}`).join('\n');
    }
    // 2026-11-18 (repair round): a callers entry that cannot be read is no pass.
    if (unreadable.length) {
      listed.code = 1;
      listed.out += '\n' + unreadable.map(e => `OPEN: callers entry not readable — "${e.slice(0, 80)}": compare that changed function with the list's Names yourself, search it with places.mjs --names and close each place`).join('\n');
    }
    if (more) listed.out += `\nNOTE: ${more} more changed function(s) are not named by the size check (it prints a few rows); compare them with the list's Names yourself`;
    return listed;
  };
  // Each check's lines are printed when it ends. The places line waits for the size check: it can still change.
  const owedResults = [];
  let sizeEnded;
  const sizeDone = new Promise(resolve => { sizeEnded = resolve; });
  if (!checks.some(c => c.name === 'size')) sizeEnded(null);
  const emit = (r) => say(resultLines(r).join('\n'));
  const run = async (c) => {
    let r = null;
    try { r = await one(c); if (c.name === 'size') r = sizeView(r, opts.was); if (c.name === 'one job') r = await oneJobView(r, opts.notes || ''); }
    finally { if (c.name === 'size') sizeEnded(r); }
    if (c.name === 'size') {
      // With no --places or --siblings the size decides: skipped for a text-only change, else NOT RUN, at once.
      for (const [owes, without] of [[placesOwed, placesWithout], [siblingsOwed, siblingsWithout]]) {
        if (!owes) continue;
        const owed = without(r.out, opts.repo);
        if (owed.skipped) skipped.push(owed.skipped); else owedResults.push(owed.result);
      }
    }
    if (c.name === 'places') r = await withCallers(r, await sizeDone, c);
    // Review (task 1 PR): places.md as the places check left it; the whole run's record is for that list only.
    if (c.name === 'places' && opts.notes) placesChecked = JSON.stringify(notesParts([path.join(opts.notes, 'places.md')]));
    emit(r);
    if (c.name === 'size') owedResults.forEach(emit);
    return r;
  };
  // The list checks start first; the results keep the plan's order.
  // 2026-11-25 (owner, "the checks pass the first time"): the cheap checks run first (all but lint and the type check,
  // which may run on the test machine), and every failure is named with its fix (fixLines). 2026-12-02 (test 7, problem
  // 6): lint and the type check run too when a cheap check failed: a list line to close is no code change, and their
  // first answer came a round later. Their pass is kept for the same code.
  const order = [...checks].sort((a, b) => Number(!LISTS.test(a.name)) - Number(!LISTS.test(b.name)));
  const cheap = order.filter((c) => !isHeavyCheck(c)), heavy = order.filter(isHeavyCheck);
  const firstEnded = await runChecks(cheap, run);
  // 2026-12-08 (owner, last fix part 2, C4; test 11 problem 7): each commit opened new caller places, and two runs
  // failed on the test machine after 90 to 150 s. The places check runs here first; while it fails, the slow checks
  // (lint, types, format, build, all remote ones) do not start: they are listed as skipped, and FIX places names the
  // places to close and the command. This wins over the 2026-12-02 rule above for the places check only.
  const placesFailed = cheap.some((c, i) => c.name === 'places' && firstEnded[i] && firstEnded[i].code !== 0);
  if (placesFailed) for (const c of heavy) skipped.push({ name: c.name, why: 'it starts when the places list passes' });
  const heavyEnded = placesFailed ? [] : await runChecks(heavy, run);
  const ended = order.map((c) => (cheap.includes(c) ? firstEnded[cheap.indexOf(c)] : heavyEnded[heavy.indexOf(c)]));
  const results = [...checks.map(c => ended[order.indexOf(c)]).filter(Boolean), ...owedResults];
  const skippedText = skipped.length ? ` · ${skipped.length} skipped: ${skipped.map(s => s.name).join(', ')}` : '';
  const summary = `${label}: ${results.filter(r => r.code === 0).length} of ${results.length} checks passed${skippedText} · ${files.length} changed file(s) · ${opts.repo}`;
  const lines = [summary];
  if (synced) lines.push(synced);
  lines.push(...hereLines);
  if (smallLine) lines.push(smallLine);
  for (const r of results) lines.push(...resultLines(r));
  for (const s of skipped) lines.push(`  – ${s.name}: skipped (${s.why})`);
  for (const s of skipped) say(`  – ${s.name}: skipped (${s.why})`);
  const fixes = fixLines(results, { repo: opts.repo, base: opts.base, notes: opts.notes || (opts.places ? path.dirname(opts.places) : '') });
  for (const l of fixes) { lines.push(l); say(l); }
  say(summary);
  const ok = results.every(r => r.code === 0);
  // 2026-11-23: a whole before-proof run (no --part) keeps its answer by the tree it began on; a tree that moved during
  // the run keeps no pass (pre-review-cache.mjs rememberBeforeProof).
  // Only a run with --notes keeps a pass (re-check, 2026-11-23): without it the break plan is not checked. The list files
  // must be the same at the end as at the start, but for places.md, which the places check rewrites itself.
  if (opts.beforeProof && !opts.part && opts.notes) {
    const began = ident?.tree || startTree;
    const files = BEFORE_PROOF_FILES.map((n) => path.join(opts.notes, n));
    // The pass is saved under the list files as they were at the START (re-check 2: an edit between two reads at the end
    // got the pass). places.md is read once at the end: the places check rewrites it itself.
    const parts = notesParts(files);
    const steady = inputsOf(parts.filter(([name]) => name !== 'places.md')) === startInputs;
    const sameHead = Boolean(firstHead) && firstHead === git(opts.repo, ['rev-parse', 'HEAD']);
    const sameBase = firstBase === baseAt();
    rememberBeforeProof(opts.repo, began, ok && steady && sameHead && sameBase && began === firstTree && began === workTree(opts.repo), inputsOf(parts), firstHead, firstBase);
  }
  // 2026-11-28 (owner, batch b task 1): a whole run that passed keeps its record by the tree, HEAD, base and list files it
  // began on, and prints the record's line last, so the session log shows the run that wrote it (trusted.mjs). places.md
  // is read at the end only: the places check rewrites it itself.
  if (!opts.beforeProof && !opts.part && opts.notes && ok && fullStart.tree) {
    const files = BEFORE_PROOF_FILES.map((n) => path.join(opts.notes, n));
    const parts = notesParts(files);
    // Review (task 1 PR): a places.md edited after its check (while slower checks ran) is a list no check read: no record.
    const placesSteady = !checks.some((c) => c.name === 'places') || placesChecked === JSON.stringify(parts.filter(([name]) => name === 'places.md'));
    const steady = fullStart.tree === workTree(opts.repo) && fullStart.head === git(opts.repo, ['rev-parse', 'HEAD']) && fullStart.base === baseAt()
      && inputsOf(parts.filter(([name]) => name !== 'places.md')) === fullStart.inputs && placesSteady;
    // 2026-12-13 (Codex re-check r2, PR 111 F1): the record names the notes folder only when the run was given its full path
    // (`notesArg`: the --notes word as typed; an in-process caller passes a full path in `notes`). A relative one is kept as
    // '' and counts for no task: the owner's rule, "a result counts only when its record names this task's own notes folder
    // by full path".
    const given = opts.notesArg === undefined ? opts.notes : opts.notesArg;
    const notesFull = typeof given === 'string' && path.isAbsolute(given) ? opts.notes : '';
    const record = steady ? rememberFullRun(opts.repo, { tree: fullStart.tree, head: fullStart.head, base: opts.base, inputs: inputsOf(parts), notes: notesFull }) : null;
    if (record && !record.notes) { const l = 'NOT COUNTED: --notes is not a full path, so this run counts for no task: run it again with the notes folder\'s full path'; lines.push(l); say(l); }
    if (record) { const l = recordLine('pre-review', record.tree, record); lines.push(l); say(l); }
  }
  // 2026-12-08 (C9): the run's start and end, for the timer's "checks before review" stage.
  // Family 54: where it went. Round 4 (r4 f6): a run that never synced ran its checks here, and its record says so; a
  // second-PC run whose checks moved here says how many; a failed sync records this PC only when a check ran here.
  const s = syncing ? await syncing : null;
  const moved = here.runs ? `${here.runs} check(s) ran on this PC — ${here.why}` : '';
  rememberRunTime(opts.repo, began, ok, new Date(), !s ? `this PC — ${remote ? `no check of this run needed ${remote.host}` : 'no second PC for this task'}`
    : s.stop ? s.placed || '' : s.ok ? [s.placed || '', moved].filter(Boolean).join('; ') : here.runs ? s.placed || '' : '');
  return { ok, text: lines.join('\n') };
}

// 2026-11-19: which checks are a kept pass for the code as it is now, running nothing (for the printed status).
// { foreign, checks: [{ name, kept, at, running, keyed }] }: `kept` a pass is kept for these exact inputs (`at`:
// when it passed); `running` another run has it right now; `keyed` false for a check that is never kept or cannot
// run here. `foreign`: the FOREIGN? line, when the change set stops the checks.
export function checkStatus(opts) {
  const set = changeSet(opts.repo, opts.base);
  if (set.foreign.length) return { foreign: foreignLine(set), checks: [] };
  const { checks } = planChecks({ ...opts, set });
  const ident = runIdentity(opts.repo, opts.base);
  return {
    foreign: '',
    checks: checks.map(c => {
      const key = keyOf(c, ident, opts.notes);
      const hit = lookup(key);
      return { name: c.name, kept: Boolean(hit), at: hit ? hit.at : '', running: Boolean(runningNow(key)), keyed: Boolean(key) };
    }),
  };
}

function parse(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--before-proof') { o.beforeProof = true; continue; }
    if (k === '--no-cache') { o.noCache = true; continue; }
    if (!['--repo', '--base', '--was', '--lines', '--check', '--places', '--siblings', '--node', '--part', '--notes'].includes(k) || argv[i + 1] === undefined) throw new Error('Unknown or empty option: ' + k);
    o[k.slice(2)] = argv[++i];
  }
  if (o.part !== undefined && !PARTS.includes(o.part)) throw new Error('--part must be one of: ' + PARTS.join(', '));
  return o;
}

// --notes (2026-11-19): the notes folder's own files stand for --lines, --check, --places and --siblings (each one
// that is there). One of those options given with another file is a usage error, never a silent choice. With
// --before-proof the folder's break list and the task's test command give the break plan check.
async function fromNotes(o) {
  if (!o.notes) return {};
  const { paths, readTask } = await import('./notes-dir.mjs');
  const p = paths(o.notes);
  if (!fs.existsSync(p.dir)) throw new Error('--notes: no such folder: ' + p.dir);
  const norm = (f) => (process.platform === 'win32' ? path.resolve(f).toLowerCase() : path.resolve(f));
  for (const k of ['lines', 'check', 'places', 'siblings']) {
    if (o[k] === undefined) { if (fs.existsSync(p[k])) o[k] = p[k]; }
    else if (norm(o[k]) !== norm(p[k])) throw new Error(`--${k} ${o[k]} is not the notes folder's file (${p[k]}): give --notes alone, or the same file`);
  }
  if (!o.beforeProof || !fs.existsSync(p.breaks)) return {};
  let sides = [];
  try { const task = readTask(o.notes); sides = (task && task.sides || []).filter(s => s && Array.isArray(s.testCommand) && s.testCommand.length); } catch { /* a task file that cannot be read: the break plan fails as unchecked */ }
  return { breaks: p.breaks, proofs: sides.map((s) => ({ name: String(s.name || ''), cmd: s.testCommand, cwd: s.cwd || '' })) };
}

if (isMain(import.meta.url)) {
  try {
    const o = parse(process.argv.slice(2));
    const repo = git(path.resolve(o.repo || process.cwd()), ['rev-parse', '--show-toplevel']);
    if (!repo) throw new Error('not inside a git repository: ' + (o.repo || process.cwd()));
    const integration = git(repo, ['config', '--get', 'sanad.integration']) || 'staging';
    const node = o.node || git(repo, ['config', '--get', 'sanad.node']) || process.execPath;
    const notes = await fromNotes(o);
    // Each check's lines are printed when it ends; the summary comes last.
    const { ok } = await preReview({ repo: path.resolve(repo), base: o.base || 'origin/' + integration, was: o.was, lines: o.lines && path.resolve(o.lines), check: o.check && path.resolve(o.check), places: o.places && path.resolve(o.places), siblings: o.siblings && path.resolve(o.siblings), node, beforeProof: !!o.beforeProof, noCache: !!o.noCache, part: o.part, notes: o.notes ? path.resolve(o.notes) : '', notesArg: o.notes || '', ...notes, print: (text) => process.stdout.write(text + '\n') });
    process.exitCode = ok ? 0 : 1;
  } catch (error) {
    process.stderr.write('PRE-REVIEW: ' + error.message + '\nUsage: node pre-review.mjs [--repo <path>] [--base <ref>] [--was <size>] [--notes <dir>] [--lines <file>] [--check <file>] [--places <file>] [--siblings <file>] [--node <path>] [--part lists|code] [--before-proof] [--no-cache]\n');
    process.exitCode = 2;
  }
}
