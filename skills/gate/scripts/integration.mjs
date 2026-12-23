#!/usr/bin/env node
// integration.mjs — the branch that receives this repository's PRs: shown, or saved once from the owner's own answer.
//
// 2026-12-11 (owner, PR 1 item 9): a repository with no staging, develop or dev on origin stopped every push with "ask
// which branch is the PR base", and the answer was asked again on the next task. Sanad now asks the developer once and
// saves the answer for that repository (git config --local sanad.integration <branch>). The save is the owner's answer
// only: it is written ONLY when
//   - origin has that branch (git rev-parse --verify refs/remotes/origin/<branch>);
//   - the owner's newest typed message in this session's log names it as a whole word (the hooks' own reader,
//     transcript-scan.js humanWords, says which messages the owner typed; a tool result or a file never counts); and
//   - it is the only branch of origin that message names.
// Otherwise nothing is written and one line says what is missing. A main or release branch name (main, master, prod,
// production, release/*) is saved too when the owner typed it, since it is their answer; the output says so.
//
// Usage: node integration.mjs show --repo <repo>
//        node integration.mjs save --repo <repo> --branch <branch> [--transcript <session log>]
// show prints `INTEGRATION: <branch> (…)` or `INTEGRATION: NONE …`. Exit 0: shown or saved. 1: not saved (the line
// says why). 2: usage error.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { loadScan, transcriptCandidates, codexSession, codexUserMessages } from './note-check.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `integration.mjs — the branch that receives this repository's PRs: shown, or saved once from the owner's own answer.
Usage: node integration.mjs show --repo <repo>
       node integration.mjs save --repo <repo> --branch <branch> [--transcript <session log>]
save writes only a branch origin has, that the owner's newest typed message names, and the only one it names.
Exit 0: shown or saved. 1: not saved (the line says why). 2: usage error.
Example: node {script} save --repo /work/shop --branch develop`);

// A path in a printed command: forward slashes, quoted when it holds a space or another shell character.
const shellPath = (p) => { const s = String(p).replace(/\\/g, '/'); return /^[A-Za-z0-9_./:~+@%,-]+$/.test(s) ? s : `"${s}"`; };
const SELF = shellPath(fileURLToPath(import.meta.url));

// The usual integration branches, in the order the hooks look for them (session-start.js, policy-guard.js).
export const USUAL = ['staging', 'develop', 'dev'];
export const PROD_BRANCH = /^(main|master|prod|production|release(\/.+)?)$/i;

function git(cwd, args) {
  try { return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 30000 }).replace(/\r?\n$/, ''); }
  catch { return null; }
}

/** The branch names origin has, as this clone last fetched them (no network). */
export function originBranches(top) {
  return (git(top, ['for-each-ref', '--format=%(refname)', 'refs/remotes/origin']) || '').split(/\r?\n/)
    .map((r) => r.replace(/^refs\/remotes\/origin\//, '')).filter((b) => b && b !== 'HEAD');
}

/**
 * The words of a message that can be branch names: runs of letters, digits and _ . / -, with a sentence's end dot
 * taken off. `origin/<name>` also counts as <name>. Another script (Arabic) or punctuation ends a word.
 */
export function branchWords(message) {
  const out = new Set();
  for (const raw of String(message || '').split(/[^A-Za-z0-9_./-]+/)) {
    const w = raw.replace(/[./]+$/, '').replace(/^[./]+/, '');
    if (!w) continue;
    out.add(w);
    if (w.startsWith('origin/') && w.length > 'origin/'.length) out.add(w.slice('origin/'.length));
  }
  return out;
}

// The sentences of a message: cut after . ! ? ; ؟ ؛ followed by a space, and at each new line.
const sentencesOf = (message) => String(message || '').split(/(?<=[.!?;؟؛])\s+|\r?\n+/).filter((s) => s.trim());
// Words that turn a sentence around. English by word; Arabic by whole word, with a leading و or ف and the short vowel
// marks taken off. scripts/remote/second-pc.mjs keeps the same lists for the second PC's ask.
// 2026-12-12 (Codex re-check PR 109 N16): "Use trunk instead." was refused: "instead" alone counted as a no. Alone it is a
// yes for the branch the sentence names; only "instead of <branch>" turns down that branch (insteadOf below).
const NEGATIVE_EN = /\b(?:not|no|never|nor|without|avoid(?:ing)?|skip(?:ping)?|except|rather\s+than|dont|cannot)\b|n't\b/i;
const NEGATIVE_AR = /^[وف]?(?:لا|لن|لم|ليس|ليست|مش|مو|ما|بدون|دون|غير|تجنب|بلاش|إلا|الا|عدا|سوى|ممنوع)$/;
// The names right after "instead of" (an optional "using", "the", "branch"), joined by a comma, "or" or "and":
// "Use trunk instead of main and dev." turns down main and dev, not trunk.
const BRANCH_WORD = '[A-Za-z0-9_./-]+';
const INSTEAD_OF = new RegExp(`\\binstead\\s+of\\s+(?:using\\s+)?(?:the\\s+)?(?:branch\\s+)?(${BRANCH_WORD}(?:\\s*(?:,|\\bor\\b|\\band\\b)\\s*(?:the\\s+)?${BRANCH_WORD})*)`, 'gi');
/** The branch names a sentence turns down with "instead of". */
export const insteadOf = (sentence) => new Set([...String(sentence || '').matchAll(INSTEAD_OF)].flatMap((m) => [...branchWords(m[1])]));
/** Whether the sentence turns `branch` down: a negative word, or "instead of <branch>". */
export function turnsDown(sentence, branch) {
  const s = String(sentence || '').replace(/[‘’]/g, "'");
  if (NEGATIVE_EN.test(s) || insteadOf(s).has(branch)) return true;
  return s.replace(/[ً-ْ]/g, '').split(/[^ء-ي]+/).some((w) => NEGATIVE_AR.test(w));
}

/** Whether `branch` may be saved from `message`: { ok, why }. `origin`: the branch names origin has. */
export function judge({ branch, origin, message }) {
  if (!origin.includes(branch)) return { ok: false, why: `origin has no branch ${branch} (fetch first, or check the name)` };
  if (message === null || message === undefined) return { ok: false, why: 'the session log holds no message the owner typed' };
  // Review (PR 1): a main or release name is saved only from words that make it the PR base ("against main", "PRs go
  // to main") or from a short answer that is little more than the name, never from a sentence that only holds the word
  // ("fix the main page").
  if (/^(?:main|master|prod|production)$|^release\//i.test(branch)) {
    const esc = branch.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    const short = String(message).trim().split(/\s+/).length <= 3;
    const asBase = new RegExp(`\\b(?:against|into|onto|to|base(?:\\s+branch)?(?:\\s+is)?)\\s+(?:the\\s+)?(?:origin/)?${esc}\\b`, 'i').test(String(message));
    if (!short && !asBase) return { ok: false, why: `the owner's newest message names ${branch} but not as the branch that receives PRs: ask the developer which branch receives PRs, and save their answer` };
  }
  const words = branchWords(message);
  if (!words.has(branch)) return { ok: false, why: `the owner's newest message does not name ${branch} as a whole word: ask the developer which branch receives PRs, and save their answer` };
  // 2026-12-12 (Codex review PR 109 F3): "Do not open PRs against main." named main as the base and saved it. A sentence
  // that names the branch and holds a word that turns it down (not, no, never, avoid, skip, instead of, Arabic negation)
  // is no answer for that branch. Only the sentences that name it are read: "There is no staging here. Use main." saves.
  if (sentencesOf(message).some((s) => branchWords(s).has(branch) && turnsDown(s, branch))) return { ok: false, why: `the owner's newest message turns ${branch} down (a "not", "no", "never", "avoid", "skip" or "instead of" in the sentence that names it): ask the developer which branch receives PRs, and save their answer` };
  // N16: a branch every naming sentence turns down ("Use trunk instead of main.") is no second answer.
  const turnedDown = (b) => sentencesOf(message).every((s) => !branchWords(s).has(b) || turnsDown(s, b));
  const others = origin.filter((b) => b !== branch && words.has(b) && !turnedDown(b));
  if (others.length) return { ok: false, why: `the owner's newest message also names ${others.join(', ')}, which origin has too: ask again for one branch` };
  return { ok: true, why: '' };
}

const projectsRoot = () => process.env.SANAD_PROJECTS_DIR || path.join(os.homedir(), '.claude', 'projects');
const real = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
// A session log is read only from the host's own projects folder: a file the author wrote elsewhere is not the owner.
function insideProjects(file) {
  const rootDir = fold(real(projectsRoot()));
  const at = fold(real(file));
  return at.startsWith(rootDir + path.sep);
}

/**
 * The owner's newest typed message in the session log: { file, message } (message null when the owner typed none), or
 * { why } when no log can be read. `transcript`: the log to read; else this session's own (note-check.mjs
 * transcriptCandidates), and on a Codex host, with no Claude log of the repository, its newest Codex session.
 */
export function ownerNewest({ top, transcript }) {
  let file = '';
  if (transcript !== undefined) {
    if (!fs.existsSync(transcript) || !fs.statSync(transcript).isFile()) return { why: `no such session log: ${transcript}` };
    if (!insideProjects(transcript)) return { why: `${transcript} is not a session log of this host (not under ${projectsRoot()})` };
    // 2026-12-12 (Codex review PR 109 F4): any log under the projects folder (another project's, an older session's)
    // could save the branch. The log must be this repository's current one: the session the host names
    // (CLAUDE_CODE_SESSION_ID), else the newest log of this repository, as note-check.mjs transcriptCandidates finds it.
    const current = transcriptCandidates(top)[0] || '';
    if (!current || fold(real(current)) !== fold(real(transcript))) return { why: `${transcript} is not this session's log of ${top}${current ? ` (that is ${current})` : ''}: give this session's own log, or leave --transcript out` };
    file = transcript;
  } else {
    file = transcriptCandidates(top)[0] || '';
    if (!file) {
      // The Codex CLI writes its own logs; its typed messages are read the way notes.mjs reads them.
      const codex = codexSession(top);
      if (codex) { const said = codexUserMessages(top); return { file: codex, message: said.length ? said[said.length - 1] : null }; }
      return { why: `no session log of ${top} was found under ${projectsRoot()}: give --transcript <this session's log>` };
    }
  }
  let scan;
  try { scan = loadScan(); } catch (e) { return { why: String(e && e.message).split('\n')[0] }; }
  if (typeof scan.humanWords !== 'function') return { why: "the hooks' reader has no humanWords: install the hooks of the same release" };
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return { why: `the session log ${file} cannot be read (${e.code})` }; }
  let message = null;
  for (const row of text.split('\n')) {
    if (!row.trim()) continue;
    let entry; try { entry = JSON.parse(row); } catch { continue; }
    let said = null; try { said = scan.humanWords(entry); } catch { said = null; }
    if (said) message = said;
  }
  return { file, message };
}

/**
 * The branch that receives PRs, found as session-start.js finds it: the saved branch (git config sanad.integration) when
 * origin has it, else the first of staging, develop, dev that origin has. { branch, from, configured } — branch '' when
 * none; configured: the saved name, also when origin lacks it (then it is said).
 */
export function integrationOf(top) {
  const origin = originBranches(top);
  const configured = git(top, ['config', '--get', 'sanad.integration']) || '';
  if (configured && origin.includes(configured)) return { branch: configured, from: 'git config sanad.integration', configured };
  const found = USUAL.find((b) => origin.includes(b));
  return { branch: found || '', from: found ? 'found on origin' : '', configured };
}

function topOf(repo) {
  const top = git(path.resolve(repo || '.'), ['rev-parse', '--show-toplevel']);
  if (!top) throw new Error('not a git repository: ' + path.resolve(repo || '.'));
  return path.resolve(top);
}

export function show({ repo }) {
  const top = topOf(repo);
  const i = integrationOf(top);
  const stale = i.configured && i.configured !== i.branch ? `the saved branch ${i.configured} is not on origin (fetch first, or save another)` : '';
  if (!i.branch) {
    const why = stale || 'origin has no staging, develop or dev and none is saved';
    return [`INTEGRATION: NONE — ${why}: ask the developer once which branch receives PRs, then save their answer: node ${SELF} save --repo ${shellPath(top)} --branch <their answer>`];
  }
  return [`INTEGRATION: ${i.branch} (${i.from})${stale ? ` — ${stale}` : ''}`];
}

/** Saves the owner's answer: { ok, lines }. */
export function save({ repo, branch, transcript }) {
  const top = topOf(repo);
  const b = String(branch || '').trim();
  const refuse = (why) => ({ ok: false, lines: [`INTEGRATION: not saved — ${why}`] });
  if (!b || b.startsWith('-') || git(top, ['check-ref-format', '--branch', b]) === null) return refuse(`${JSON.stringify(b)} is not a branch name`);
  if (git(top, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${b}`]) === null) return refuse(`origin has no branch ${b} (fetch first, or check the name)`);
  const owner = ownerNewest({ top, transcript });
  if (owner.why) return refuse(owner.why);
  const verdict = judge({ branch: b, origin: originBranches(top), message: owner.message });
  if (!verdict.ok) return refuse(verdict.why);
  try { execFileSync('git', ['config', '--local', 'sanad.integration', b], { cwd: top, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] }); }
  catch (e) { return refuse(`git config --local sanad.integration ${b} failed (${String(e && e.stderr || e.message).trim().split('\n')[0]})`); }
  const lines = [`INTEGRATION: saved ${b} for ${top.replace(/\\/g, '/')} (git config --local sanad.integration ${b}); the owner named it in ${owner.file.replace(/\\/g, '/')}`];
  if (PROD_BRANCH.test(b)) lines.push(`INTEGRATION NOTE: ${b} is a main or release branch name; it is saved only because the owner typed it as the branch that receives PRs`);
  return { ok: true, lines };
}

function parse(argv) {
  const o = { cmd: argv[0] || '' };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i], v = argv[i + 1];
    if (!['--repo', '--branch', '--transcript'].includes(a) || v === undefined) throw new Error('Unknown or empty option: ' + a);
    o[a.slice(2)] = v;
    i++;
  }
  if (o.cmd === 'save' && !o.branch) throw new Error('save needs --branch <the branch the owner named>');
  return o;
}

/** Exit 0, 1 or 2. */
export function main(argv, print = (l) => process.stdout.write(l + '\n')) {
  let o;
  try {
    o = parse(argv);
    if (!['show', 'save'].includes(o.cmd)) throw new Error('give show or save');
  } catch (e) {
    process.stderr.write(`INTEGRATION: ${e.message}\nUsage: integration.mjs show --repo <repo>\n       integration.mjs save --repo <repo> --branch <branch> [--transcript <session log>]\n`);
    return 2;
  }
  try {
    if (o.cmd === 'show') { for (const l of show(o)) print(l); return 0; }
    const r = save(o);
    for (const l of r.lines) print(l);
    return r.ok ? 0 : 1;
  } catch (e) { process.stderr.write(`INTEGRATION: ${e.message}\n`); return 2; }
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
