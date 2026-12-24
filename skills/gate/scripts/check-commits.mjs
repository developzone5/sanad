#!/usr/bin/env node
// check-commits.mjs — the branch is one task in one clean commit (team rule 2026-11-08: "Keep each PR
// to one task and one commit. Write a clean Conventional Commit message with the ticket ID, e.g.
// fix(homework): clear filter on second click (LRK-825)").
//
// Checks the commits on HEAD since it left <base>:
//   - exactly one commit (none yet passes, with a note: the check runs again before the push)
//   - its subject is a Conventional Commit: type(scope): text, at most 72 characters
//   - the subject ends with exactly one ticket ID in brackets, e.g. (LRK-825): one task per PR
// A repository without tickets turns the ID part off: git config sanad.ticketRequired false. One task the
// user called "no ticket" turns it off for its branch: git config branch.<branch>.sanadNoTicket true
// (lines.mjs --no-ticket writes it).
// 2026-12-11 (owner, PR 1 item 8): the ID is asked for only when the task started from a ticket, that is when the
// task's ticket text holds an ID (ticketRule). `git config sanad.ticketRequired true` asks for it on every task.
//
// Usage: node check-commits.mjs [--repo <path>] [--base <ref>] [--notes <the task's notes folder>]
// Exit 0: all clear. 1: a rule is broken (each printed). 2: usage error.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isMain } from './is-main.mjs';
import { taskDirOf } from './notes-dir.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `check-commits.mjs — the branch is one task in one clean commit: one commit since <base>, a Conventional Commit subject of at most
72 characters, ending with the ticket ID in brackets when the task started from a ticket.
Usage: node check-commits.mjs [--repo <path>] [--base <ref>] [--notes <the task's notes folder>]
Exit 0: all clear. 1: a rule is broken (each printed). 2: usage error.
Example: node {script} --repo /work/shop --base origin/develop --notes /work/notes/shop-142`);

const TYPES = 'feat|fix|perf|refactor|test|docs|chore|build|ci|style|revert';
const SUBJECT = new RegExp(`^(?:${TYPES})(?:\\([a-z0-9._/-]+\\))?!?: \\S.*$`);
const TICKET = /[A-Z][A-Z0-9]+-\d+/g;
// A ticket ID in the task's ticket text: the same test as sanad.mjs readFacts (ticket.hasId).
const TICKET_WORD = /\b[A-Z][A-Z0-9]+-\d+\b/g;
// Review (PR 1): names of standards and hashes that look like an ID are no ticket (UTF-8, SHA-256, ISO-8601, RFC-9110).
const NOT_TICKET = /^(?:UTF|UCS|SHA|MD|ISO|RFC|CVE|CWE|ECMA|ES|HTTP|TLS|SSL|IPV|AES|RSA|PEP|GPL|LGPL|ASCII|ANSI|IEEE|BASE|CRC|ARM|X|W3C)-\d+$/;
/** The ticket IDs a ticket text holds, each once, in order. */
export function ticketIdsIn(text) {
  return [...new Set(String(text || '').match(TICKET_WORD) || [])].filter((id) => !NOT_TICKET.test(id));
}

// The problems with one commit subject. `ticketIds`: the IDs of the task's ticket; when given, the subject's ID must be
// one of them (a typo or another task's ID is named).
export function subjectProblems(subject, { ticketRequired = true, ticketIds = [] } = {}) {
  const problems = [];
  if (!SUBJECT.test(subject)) problems.push(`not a Conventional Commit subject ("type(scope): text", type one of ${TYPES.replace(/\|/g, ', ')}): ${subject}`);
  if (subject.length > 72) problems.push(`the subject has ${subject.length} characters; at most 72`);
  if (ticketRequired) {
    const ids = subject.match(TICKET) || [];
    const end = / \(([A-Z][A-Z0-9]+-\d+)\)$/.exec(subject);
    const example = ticketIds.length ? ticketIds[0] : 'LRK-825';
    if (!end) problems.push(`the subject does not end with the ticket ID in brackets, e.g. "fix(homework): clear filter on second click (${example})": ${subject}`);
    else if (ids.length > 1) problems.push(`the subject names ${ids.length} tickets (${ids.join(', ')}): one task per PR`);
    else if (ticketIds.length && !ticketIds.includes(end[1])) problems.push(`the subject names ${end[1]}, but the task's ticket is ${ticketIds.join(' or ')}: ${subject}`);
  }
  return problems;
}

const readText = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };

/**
 * The task's ticket text, read as sanad.mjs readFacts reads it: task.json's `ticket` file, else ticket-text.md, else
 * ticket.md of the notes folder. { text, from } ('' when there is none).
 */
export function ticketTextOf(notes) {
  if (!notes) return { text: '', from: '' };
  const at = (name) => path.join(notes, name);
  let task = null;
  try { task = JSON.parse(readText(at('task.json'))); } catch { task = null; }
  const files = [task && typeof task.ticket === 'string' ? task.ticket : '', at('ticket-text.md'), at('ticket.md')].filter(Boolean);
  for (const file of files) { const text = readText(file); if (text.trim()) return { text, from: file }; }
  return { text: '', from: '' };
}

/**
 * Whether the commit subject must end with a ticket ID: { required, ids, why }. In this order:
 * sanad.ticketRequired false -> no; the branch marked no-ticket (lines.mjs --no-ticket) -> no; sanad.ticketRequired true
 * -> yes; otherwise yes only when the task's ticket text holds an ID, and the subject's ID must be one of its IDs.
 * `ticketRequired`: the git config value as written ('' when unset). `notes`: the task's notes folder ('' when none).
 */
export function ticketRule({ ticketRequired = '', noTicket = false, notes = '' } = {}) {
  const setting = String(ticketRequired || '').trim();
  if (/^false$/i.test(setting)) return { required: false, ids: [], why: 'git config sanad.ticketRequired is false' };
  if (noTicket) return { required: false, ids: [], why: 'this branch is marked as a task with no ticket' };
  const ticket = ticketTextOf(notes);
  const ids = ticketIdsIn(ticket.text);
  if (/^true$/i.test(setting)) return { required: true, ids, why: 'git config sanad.ticketRequired is true' };
  if (!notes) return { required: false, ids: [], why: 'no task record for this work tree, so no ticket to name' };
  if (!ticket.text) return { required: false, ids: [], why: `the task has no ticket text in ${notes}` };
  if (!ids.length) return { required: false, ids: [], why: `the task's ticket text (${ticket.from}) holds no ticket ID` };
  return { required: true, ids, why: `the task's ticket text (${ticket.from}) names ${ids.join(', ')}` };
}

function git(cwd, args) {
  try { return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return null; }
}

/**
 * The commits on HEAD since it left `base`: { from, commits } (oldest first), or null when there is no merge base.
 * 2026-12-08 (owner, last fix part 2, C5; test 11 problem 8): `sanad.mjs round` reads it first, so two commits are said
 * before the round starts, not by a failed pre-review run.
 */
export function commitsSince(top, base) {
  const from = git(top, ['merge-base', base, 'HEAD']);
  if (!from) return null;
  return { from, commits: (git(top, ['rev-list', '--reverse', `${from}..HEAD`]) || '').split(/\r?\n/).filter(Boolean) };
}
/** The exact squash command: the merge base written out (no variable, no subshell), then one commit. */
// Review by Codex (2026-12-08): a folder with a space (C:/Work/My Project) is quoted, or git gets C:/Work/My.
export const squashCommand = (top, from) => {
  const s = String(top).replace(/\\/g, '/');
  const r = /^[A-Za-z0-9_./:~+@%,-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
  return `git -C ${r} reset --soft ${from} && git -C ${r} commit -m MESSAGE`;
};

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const top = git(path.resolve(opt('--repo') || process.cwd()), ['rev-parse', '--show-toplevel']);
  if (!top) { console.error('check-commits: not inside a git repository'); process.exit(2); }
  const base = opt('--base') || 'origin/' + (git(top, ['config', '--get', 'sanad.integration']) || 'staging');
  const since = commitsSince(top, base);
  if (!since) { console.error('check-commits: no merge base with ' + base); process.exit(2); }
  const { commits } = since;
  // A task the user called "no ticket" (lines.mjs --no-ticket marks its branch, 2026-11-13): said once, the
  // check does not ask again.
  const branch = git(top, ['symbolic-ref', '--short', '-q', 'HEAD']) || '';
  const noTicket = !!branch && git(top, ['config', '--get', `branch.${branch}.sanadNoTicket`]) === 'true';
  // 2026-12-11 (owner, PR 1 item 8): the task's notes folder (--notes, else this work tree's task pointer) says whether
  // the task started from a ticket. A pointer that cannot be read is said, and then no ID is asked for.
  let notes = opt('--notes') ? path.resolve(opt('--notes')) : '', notesProblem = '';
  if (!notes) { try { notes = taskDirOf(top); } catch (e) { notesProblem = String(e && e.message).split('\n')[0]; } }
  const rule = ticketRule({ ticketRequired: git(top, ['config', '--get', 'sanad.ticketRequired']) || '', noTicket, notes });
  if (!rule.required) console.log(`COMMITS NOTE: no ticket ID asked for: ${notesProblem ? `the task pointer cannot be read (${notesProblem})` : rule.why}`);
  const problems = [];
  if (commits.length > 1) problems.push(`${commits.length} commits since ${base}: squash them into one before the push (one task, one commit per PR); pre-review does it itself when the work tree is clean and none of them is pushed, and its "one commit — left as it is" line says why it did not`);
  for (const c of commits) for (const p of subjectProblems(git(top, ['log', '-1', '--format=%s', c]) || '', { ticketRequired: rule.required, ticketIds: rule.ids })) problems.push(`${c.slice(0, 10)}: ${p}`);
  for (const p of problems) console.log('COMMIT: ' + p);
  console.log(problems.length ? `COMMITS: ${problems.length} problem(s)` : commits.length ? 'COMMITS: one clean commit' : 'COMMITS: no commit yet (checked again before the push)');
  process.exitCode = problems.length ? 1 : 0;
}
