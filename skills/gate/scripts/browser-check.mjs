#!/usr/bin/env node
// browser-check.mjs — each page a change touches, opened in a real browser before the owner's own check.
//
// 2026-11-25 (owner, batch x task 2): a page change reached the owner unopened, and the owner found by hand what a
// browser run shows in a minute: a console error, a failed request, a missing text, the wrong role's view. This tool
// opens each page of the task's plan once per role and once per language the ticket names, and records: the page
// loaded; the console errors; the failed requests; and for each ticket line that names something visible, whether it
// was seen. One screenshot per page, role and language goes to <notes>/browser/. It prints a short table for the final
// report. No guard reads its result.
//
// The browser tool belongs to Sanad, never to the project (owner's words, 2026-11-25: "Sanad keeps its own copy in its
// own folder and drives the Edge or Chrome already on this PC. Nothing is added to any project."). `setup` installs
// playwright-core, pinned, once in Sanad's own folder (~/.claude/tools/browser-check; SANAD_BROWSER_TOOL_DIR in tests);
// it drives the installed Edge, else Chrome (channel msedge / chrome), and downloads no browser. On a PC without that
// install, or without Edge and Chrome, the run prints one line, `browser check: not done — …`, exits 3, and the step is
// not done.
//
// 2026-12-02 (owner, the last faults of test 7): the check never waits for nothing. `run` looks for the accounts record
// (the site file) first: without it, one line, `browser check: not done — no accounts record for <repo>`, and no app is
// started. With it, and with a browser on this PC, `run` starts the app itself (remote-web.sh on the test machine, which
// gives the container engine 60 s); an app that does not start is the same one line with the reason. `--url <address>`
// names an app that already runs this code: none is started.
//
// Where the test accounts come from: the site file, outside every repository and outside the notes folder. The site
// file is `--site <file>`, else `git config sanad.browserSite`, else ~/.claude/state/browser-sites/<repository folder
// name>-<12 hex of its common git folder>.json (one per repository, shared by its work trees). It holds the sign-in
// steps, how a language is chosen, and one account per role:
//   { "url": "http://localhost:3000",   (the one address the accounts belong to: no password is typed anywhere else)
//     "login": { "path": "/login", "user": "#login-email", "password": "#login-password", "submit": "button[type=submit]" },
//     "language": { "localStorage": { "ui-storage": "{\"state\":{\"language\":\"{lang}\"},\"version\":0}" } },
//     "accounts": { "Teacher": { "user": "teacher@example.test", "passwordEnv": "EQ_TEACHER_PASSWORD" } } }
// A role's password is `passwordEnv` (an environment variable, preferred) or `password`. No password is ever written
// to the notes, the table, the report or the screenshots' names; the table names the role only.
//
// The task's plan is <notes>/browser-plan.json, written by the builder from the ticket:
//   { "url": "http://localhost:3000", "pages": ["/settings"], "roles": ["Teacher", "Admin"], "languages": ["ar", "en"],
//     "lines": [{ "id": "T1", "see": { "ar": ["معلم"], "en": ["Teacher"] }, "pages": ["/settings"], "roles": ["Teacher"] }] }
// `see` is a list of texts (any language) or one list per language. `pages` and `roles` on a line limit where it is
// looked for (default: every page and role of the plan).
//
// 2026-12-12 (owner, PR 3 item 6, D8): the accounts record was a file the owner wrote by hand, and a PC without the
// browser tool stopped at "run setup". Now:
//   - `accounts` saves the record, asked once at the plan stop: the app's address and one test account per role (the
//     user name, and an environment variable that holds the password, or a local test password). It writes only to
//     the site file outside the repository (a path inside it is refused). A local password is saved only there, in a
//     file only the user can read where the system allows it, and is never printed. `--none --words "<his words>"`
//     saves the owner's decline (his own typed words only), so it is not asked again.
//   - the site file needs no `login` selectors: `run` finds the sign-in form (one password box, the user box before it,
//     its submit button) on the sign-in page (`login.path`, else the page itself).
//
// 2026-12-13 (owner, rules 3 and 4, replacing the free reading of rounds r2-r4):
//   - Rule 3: "the browser-check decline: only a short fixed list of clear, lasting declines as the owner's whole message
//     turns the check off for the project. Anything else ('for now', 'for 24h', a question) changes nothing and keeps the
//     saved accounts." `--none --words` saves a decline only when the words are one of DECLINES (case, spaces and a final
//     "." or "!" aside) and are the owner's whole newest message (notes.mjs ownerSaid, WHOLE_MESSAGE). Anything else
//     changes nothing. The way back: saving accounts again (`accounts --url … --role …`) replaces a saved decline.
//   - Rule 4: "the sign-in result: a sign-in passes only when the signed-in marker saved with the account is seen (a text
//     or element the owner names once, asked together with the accounts). No marker, or the marker not seen: 'sign-in not
//     proven', never a pass." The marker is `login.signedInText` (a text) or `login.signedIn` (a CSS selector), saved by
//     `accounts --signed-in-text "<text>"` or `--signed-in "<selector>"`. No guess from forms, cookies or addresses. A
//     marker already shown while signed out (on the row's page or the sign-in page) proves nothing: not proven either.
//     A marker text is the whole text of one element, letter for letter (MARKER_RULE); every element that matches is
//     checked, and any shown one counts (Codex re-check r2, PR 111 F3, F4).
//   - `run` installs its own tool when it is missing (`setup`); SANAD_NPM names a script run with Node in place of npm
//     (tests).
//   - a finished run ends with `FOR YOUR CHECK:`: the link, each role and its user name (never a password), and up to
//     3 lines to check by hand. Any stop prints one line, `browser check: not done — <why>`. No guard reads it, and it
//     never blocks "ready".
//
// Usage: node browser-check.mjs setup
//        node browser-check.mjs accounts --repo <path> --url <app address> --role "<Role>=<user>" (--password-env <VAR> | --password <value>)
//               [--role "<Role>=<user>" (--password-env <VAR> | --password <value>) ...] [--signed-in-text "<text>" | --signed-in "<selector>"]
//               [--login-path </login>] [--site <file>]
//        node browser-check.mjs accounts --repo <path> --none --words "<one of DECLINES, as the owner typed it>" [--site <file>] [--transcript <session log>]
//        node browser-check.mjs run --notes <dir> [--plan <file>] [--site <file>] [--repo <path>] [--url <base url>] [--steps-file <try-it steps>]
//        node browser-check.mjs status
// Each --password-env or --password belongs to the --role right before it.
// Exit 0: every row passed (accounts: saved). 1: a row failed (fix it, or write it as a note with the reason; never leave
// it out of the report). 2: a usage error (a bad plan or site file; accounts: refused). 3: not done (no accounts record or
// the owner declined, no browser tool or browser on this PC, or the app did not start).
import fs from 'node:fs';
import os from 'node:os';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { bashEnv, gitBash } from './git-bash.mjs';
import { workTreeId } from './kept.mjs';
import { mainCheckout } from './backlog.mjs';
import { answerHelp } from './help.mjs';
import { faultLine, remoteTool } from './remote-tools.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `browser-check.mjs — each page a change touches, opened in a real browser before the owner's own check.
Usage: node browser-check.mjs setup
       node browser-check.mjs accounts --repo <path> --url <app address> --role "<Role>=<user>" (--password-env <VAR> | --password <value>) [--role ...]
            [--signed-in-text "<text>" | --signed-in "<selector>"] [--login-path </login>] [--site <file>]
       node browser-check.mjs accounts --repo <path> --none --words "<one of DECLINES, as the owner typed it>" [--site <file>] [--transcript <session log>]
       node browser-check.mjs run --notes <dir> [--plan <file>] [--site <file>] [--repo <path>] [--url <base url>] [--steps-file <try-it steps>]
       node browser-check.mjs status
Each --password-env or --password belongs to the --role right before it.
Exit 0: every row passed (accounts: saved). 1: a row failed. 2: usage error. 3: not done (no accounts, no browser, or the app did not start).
Example: node {script} accounts --repo /work/shop --url http://localhost:3000 --role "Teacher=teacher@example.test" --password-env SHOP_TEACHER_PASSWORD`);

export const PLAYWRIGHT_VERSION = '1.65.0';
export const toolDir = (env = process.env) => env.SANAD_BROWSER_TOOL_DIR || path.join(os.homedir(), '.claude', 'tools', 'browser-check');
class UsageError extends Error {}
const usage = (m) => new UsageError(m);
const slash = (p) => String(p).replace(/\\/g, '/');
// One shell word for Git Bash, as steps.mjs q (2026-12-09, owner: "every path in a printed command is quoted").
const word = (p) => { const v = slash(p); return /^[A-Za-z0-9_\/.:=,@%+~-]+$/.test(v) ? v : `'${v.replace(/'/g, `'\\''`)}'`; };
export const NOT_DONE = 'browser check: not done — ';

// ---- the plan and the site file ------------------------------------------------------------------------------

const LANG = /^[a-z]{2}(?:-[A-Za-z]{2,4})?$/;
// 2026-12-12 (Codex review PR 111 F9): an address with user:password@ passed and was printed whole. Such an address is
// refused everywhere, and the refusal never shows it.
// 2026-12-12 (Codex re-check, PR 111 F9): an address the URL reader cannot read ("http://u:pw@host:99999") passed as one
// without a login and was saved and printed whole. Such an address with an "@" anywhere now counts as holding one.
const loginInUrl = (u) => { try { const x = new URL(String(u)); return Boolean(x.username || x.password); } catch { return String(u).includes('@'); } };
const LOGIN_IN_URL = 'holds a user name or password (user:password@): give the bare address; the accounts go in the site file';
// An address as it may be printed: one that holds a login is named, never shown (an older record can hold one).
const shownUrl = (u) => (loginInUrl(u) ? 'an address with a user name or password (not shown)' : String(u));
export function readPlan(text) {
  let p;
  try { p = JSON.parse(text); } catch { throw usage('the plan is not valid JSON'); }
  const out = [];
  if (!p || typeof p !== 'object') throw usage('the plan is not an object');
  if (p.url !== undefined && !/^https?:\/\/[^\s]+$/.test(String(p.url))) out.push('url is an http(s) address');
  if (!Array.isArray(p.pages) || !p.pages.length || !p.pages.every((x) => typeof x === 'string' && x.startsWith('/'))) out.push('pages is a list of paths that start with /');
  if (!Array.isArray(p.roles) || !p.roles.length || !p.roles.every((x) => typeof x === 'string' && x.trim())) out.push('roles is a list of role names from the ticket');
  const langs = p.languages === undefined ? [''] : p.languages;
  if (!Array.isArray(langs) || !langs.length || !langs.every((x) => x === '' || LANG.test(String(x)))) out.push('languages is a list of language codes (ar, en)');
  const lines = p.lines === undefined ? [] : p.lines;
  if (!Array.isArray(lines)) out.push('lines is a list');
  else for (const [i, l] of lines.entries()) {
    const at = `line ${l && l.id ? l.id : i + 1}`;
    if (!l || !/^T\d+$/.test(String(l.id || ''))) { out.push(`${at}: id is the ticket line's T<n>`); continue; }
    const see = l.see;
    const okList = (v) => Array.isArray(v) && v.length && v.every((s) => typeof s === 'string' && s.trim());
    if (!(okList(see) || (see && typeof see === 'object' && !Array.isArray(see) && Object.values(see).length && Object.values(see).every(okList)))) out.push(`${at}: see is a list of texts, or one list per language`);
    // Review round (2026-11-25): a line with texts for one language only was never looked for in the others, and its
    // rows passed. One list per language must name every language of the plan.
    else if (!Array.isArray(see)) {
      const missing = (Array.isArray(langs) ? langs : []).filter((g) => !Object.prototype.hasOwnProperty.call(see, g));
      if (missing.length) out.push(`${at}: see has no texts for ${missing.map((g) => g || 'the plan without languages').join(', ')}: give a list for every language of the plan, or one list for all`);
    }
    if (l.pages !== undefined && !(Array.isArray(l.pages) && l.pages.length && l.pages.every((x) => p.pages && p.pages.includes(x)))) out.push(`${at}: its pages are pages of the plan`);
    if (l.roles !== undefined && !(Array.isArray(l.roles) && l.roles.length && l.roles.every((x) => p.roles && p.roles.includes(x)))) out.push(`${at}: its roles are roles of the plan`);
  }
  if (out.length) throw usage(`the plan: ${out.join('; ')}`);
  return { url: p.url ? String(p.url).replace(/\/+$/, '') : '', pages: p.pages, roles: p.roles, languages: langs, lines };
}
export function readSite(text, roles, env = process.env) {
  let s;
  try { s = JSON.parse(text); } catch { throw usage('the site file is not valid JSON'); }
  const out = [];
  if (s && s.declined) throw usage('the site file holds the owner\'s decline: no accounts to sign in with');
  // 2026-12-12 (PR 3, D8): `login` may be left out; then the run finds the sign-in form itself. When it is given, its
  // path is the sign-in page, and its selectors are all three or none (none: the form is found on that page).
  const l = s && s.login !== undefined && s.login !== null ? s.login : null;
  const SELECTORS = ['user', 'password', 'submit'];
  const given = l && typeof l === 'object' ? SELECTORS.filter((k) => l[k] !== undefined) : [];
  // 2026-12-13 (owner, rule 4): login may hold the signed-in marker alone, so its path may be left out (the page itself).
  if (l && (typeof l !== 'object' || (l.path !== undefined && (typeof l.path !== 'string' || !l.path.startsWith('/'))) || !(given.length === 0 || (given.length === 3 && SELECTORS.every((k) => typeof l[k] === 'string' && l[k]))))) out.push('login holds path (the sign-in page, starts with /) and either all of user, password and submit (CSS selectors) or none of them (the run finds the form); path may be left out (the page itself), or leave login out');
  // 2026-12-13 (owner, rule 4): the signed-in marker, the only proof of a sign-in: a CSS selector (signedIn) or a text
  // (signedInText) shown only once signed in. One of them; without either, every row reads "sign-in not proven".
  if (l && typeof l === 'object' && l.signedIn !== undefined && (typeof l.signedIn !== 'string' || !l.signedIn.trim())) out.push('login.signedIn is a CSS selector of something shown only when signed in');
  if (l && typeof l === 'object' && l.signedInText !== undefined && (typeof l.signedInText !== 'string' || !l.signedInText.trim())) out.push('login.signedInText is a text shown only when signed in');
  if (l && typeof l === 'object' && l.signedIn !== undefined && l.signedInText !== undefined) out.push('login holds one signed-in marker: signedIn (a CSS selector) or signedInText (a text), not both');
  const accounts = (s && s.accounts) || {};
  for (const r of roles) {
    const a = accounts[r];
    if (!a || typeof a.user !== 'string' || !a.user) { out.push(`no account for the role ${r}`); continue; }
    if (a.passwordEnv !== undefined ? !env[a.passwordEnv] : typeof a.password !== 'string' || !a.password) out.push(`the role ${r} has no password (${a.passwordEnv ? `the variable ${a.passwordEnv} is empty` : 'password or passwordEnv'})`);
  }
  if (s && s.language !== undefined && !(s.language.localStorage && typeof s.language.localStorage === 'object')) out.push('language holds localStorage: { key: value with {lang} }');
  // Review round (2026-11-25): the plan's address decided where the saved passwords were typed. The site file names
  // the one address its accounts belong to; a run on any other address types no password.
  if (!s || !/^https?:\/\/[^\s/]+/.test(String(s.url || ''))) out.push('url is the address the accounts belong to (http://localhost:3000): no password is typed anywhere else');
  else if (loginInUrl(s.url)) out.push(`url ${LOGIN_IN_URL}`);
  if (out.length) throw usage(`the site file: ${out.join('; ')}`);
  const secret = (r) => (accounts[r].passwordEnv !== undefined ? env[accounts[r].passwordEnv] : accounts[r].password);
  // Where a role's password comes from, in words: the variable's name or "the saved test password", never the value.
  const from = (r) => (accounts[r].passwordEnv !== undefined ? `the variable ${accounts[r].passwordEnv}` : 'the saved test password');
  // 2026-12-12 (Codex review PR 111 F11): every account's password, not only the row's role, is hidden in every result.
  const secrets = () => Object.values(accounts).map((a) => (a && typeof a === 'object' ? (a.passwordEnv !== undefined ? env[a.passwordEnv] : a.password) : ''))
    .filter((x) => typeof x === 'string' && x);
  return { login: l, language: s.language || null, user: (r) => accounts[r].user, secret, secrets, from, url: s.url ? String(s.url).replace(/\/+$/, '') : '' };
}
// The main checkout's folder name: every worktree of a repository shares one accounts record.
export function repoName(repo) {
  try { return path.basename(execFileSync('git', ['-C', repo, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim().replace(/[\\/]\.git$/, '')); } catch { return path.basename(repo); }
}
// 2026-12-12 (Codex review PR 111 F12): two repositories with one folder name shared <name>.json, so one app got the
// other's accounts. The name now holds a hash of the repository's common git folder: the same for all its work trees,
// different for every repository. Outside git, the folder itself is the key.
export function siteKey(repo) {
  let common = '';
  try { common = execFileSync('git', ['-C', repo, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim(); } catch { common = ''; }
  const key = fold(slash(realUp(common || path.resolve(repo))));
  const name = repoName(repo).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|-+$/g, '').slice(0, 60) || 'repo';
  return `${name}-${createHash('sha256').update(key).digest('hex').slice(0, 12)}`;
}
export function siteFile(repo, given, env = process.env) {
  if (given) return path.resolve(given);
  let configured = '';
  try { configured = execFileSync('git', ['-C', repo, 'config', '--get', 'sanad.browserSite'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim(); } catch { configured = ''; }
  if (configured) return path.resolve(configured);
  const state = env.SANAD_STATE_DIR || path.join(os.homedir(), '.claude', 'state');
  return path.join(state, 'browser-sites', `${siteKey(repo)}.json`);
}
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const declinedIn = (rec) => Boolean(rec && typeof rec === 'object' && rec.declined);
export const declineLine = (repo) => `${NOT_DONE}the owner declined the browser check for ${repoName(repo)}`;
/** What `ready` and the plan show of the browser check: { record, asked, line }. `record`: an accounts record to sign in
 *  with; `asked`: the owner was asked already (a record, or his saved decline: asked and no record). Only a finished run
 *  of this very code counts as a run; the line is information, never one of the counted items. */
export function browserState(repo, notes, tree) {
  const sf = siteFile(repo);
  const asked = fs.existsSync(sf);
  const declined = asked && declinedIn(readJson(sf));
  const record = asked && !declined;
  let saved = null, said = '';
  try { saved = JSON.parse(fs.readFileSync(path.join(notes, 'browser.json'), 'utf8')); } catch { /* no finished run */ }
  try { said = fs.readFileSync(path.join(notes, 'browser.md'), 'utf8').split('\n')[0].trim(); } catch { /* no run */ }
  const rows = saved && Array.isArray(saved.rows) && saved.rows.length ? saved.rows : null;
  const line = rows && tree && saved.tree === tree ? `browser check: ${rows.length} row(s), ${rows.filter((r) => !r || r.passed !== true).length} failed`
    : declined ? declineLine(repo)
    : !record ? `${NOT_DONE}no accounts record for ${repoName(repo)}`
    : rows ? `${NOT_DONE}the last run read other code: run it again`
    : said.startsWith(NOT_DONE) ? said : `${NOT_DONE}not run yet`;
  return { record, asked, line };
}
// 2026-12-16 (owner, PR 113 family 36, round 3): Sanad's own try, read only from the receipt `run` writes (browser.json):
// the sha of the plan file it read, computed here, never passed in; the code's tree; per step the address opened and the
// address at its end (origin and path only: no query or fragment, so no token), what it saw and whether it signed in.
// It counts when that plan file is unchanged, the code is the same, and every step says yes. Returns { why, run }.
// 2026-12-17 (Codex round 4, PR 113 items 12/13): the receipt also holds the sha of try-it's steps file (run --steps-file,
// default <notes>/try-it-steps.json); `steps`, the text try-it gives the owner, must be that very file.
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const shaOf = (file) => { try { return sha256(fs.readFileSync(file, 'utf8')); } catch { return ''; } };
export function sanadTry(notes, tree, steps) {
  const run = readJson(path.join(notes, 'browser.json'));
  const rows = run && Array.isArray(run.rows) ? run.rows : [];
  const plan = shaOf(path.join(notes, 'browser-plan.json'));
  if (!run || !plan || run.planSha !== plan) return { why: 'no browser run of the plan file as it is now' };
  if (steps !== undefined && (!run.stepsSha || run.stepsSha !== sha256(steps))) return { why: 'the steps file changed since the browser run, or was not part of it' };
  if (!tree || run.tree !== tree) return { why: 'the code changed since the browser run' };
  if (!['msedge', 'chrome'].includes(run.channel) || !rows.length || !rows.every((r) => r && r.signedIn === true && r.saw === true && r.passed === true)) return { why: 'not every step of the browser run signed in, saw what it looked for and passed' };
  return { why: '', run };
}

// ---- the accounts record (`accounts`) ---------------------------------------------------------------------------

const realUp = (p) => { let at = path.resolve(p); const rest = []; while (!fs.existsSync(at)) { const up = path.dirname(at); if (up === at) return path.resolve(p); rest.unshift(path.basename(at)); at = up; } try { return path.join(fs.realpathSync.native(at), ...rest); } catch { return path.resolve(p); } };
// 2026-12-12 (Codex review PR 111 F5): a folder named "..private" read as a parent step. Only a first component that
// is exactly ".." leaves the folder.
// 2026-12-16 (Codex review PR 113, family 37): exported as the one containment helper (project-facts.mjs uses it).
// 2026-12-16 (Codex recheck PR 113, family 37, round 2): a backslash is a separator on Windows only ("..\cache" on Linux).
export const within = (outer, inner, platform = process.platform) => { const p = platform === 'win32' ? path.win32 : path.posix; const rel = p.relative(outer, inner); return rel === '' || (rel.split(p.sep)[0] !== '..' && !p.isAbsolute(rel)); };
const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
/** The repository folder (work tree or main checkout) a file would lie in, or '' when it lies outside both. */
export function insideRepo(file, repo) {
  const at = fold(realUp(file));
  let tree = '';
  try { tree = execFileSync('git', ['-C', repo, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim(); } catch { tree = ''; }
  // Review note 4: every work tree of this repository counts, not only --repo's own and the main checkout.
  let trees = [];
  try {
    trees = execFileSync('git', ['-C', repo, 'worktree', 'list', '--porcelain'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
      .split(/\r?\n/).filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9).trim()).filter(Boolean);
  } catch { trees = []; }
  for (const dir of [tree || path.resolve(repo), mainCheckout(repo), ...trees].filter(Boolean)) if (within(fold(realUp(dir)), at)) return realUp(dir);
  return '';
}
/** The folder of the git work tree a folder lies in (a .git entry in it or in a folder above it), or ''. */
export function gitTreeAbove(dir) {
  for (let at = path.resolve(dir); ; at = path.dirname(at)) {
    if (fs.existsSync(path.join(at, '.git'))) return at;
    if (path.dirname(at) === at) return '';
  }
}
/** Where the accounts record is really written: { file } (the real folder, links followed, and the file's own name),
 *  or { why } when it may not be written there.
 *  2026-12-12 (Codex review PR 111 F6, F7): a link at the destination was followed when checked and then replaced by
 *  the password file inside the repository; and only this repository's work trees were refused. Now the real folder is
 *  checked, a link (or anything but a plain file) at the destination is refused, and so is a folder inside any git work
 *  tree, this repository's or another's. */
export function accountsDestination(file, repo) {
  const given = path.resolve(file);
  const dest = path.join(realUp(path.dirname(given)), path.basename(given));
  let st = null;
  try { st = fs.lstatSync(dest); } catch { st = null; }
  if (st && st.isSymbolicLink()) return { why: `the accounts record ${slash(given)} is a link: Sanad writes its passwords only to a plain file. Remove the link, or name another --site file` };
  if (st && !st.isFile()) return { why: `the accounts record ${slash(given)} is not a file: name a file for --site` };
  const inside = insideRepo(dest, repo) || gitTreeAbove(path.dirname(dest));
  if (inside) return { why: `the accounts record ${slash(given)} would be inside the repository ${slash(inside)}: Sanad never adds its files there. Save it under the state folder (the default), or name a --site file outside every repository` };
  return { file: dest };
}
// The file is written whole through a new temporary file made readable by the user only (0600, where the system allows
// it), then moved into place: a saved password is never readable by others, not even for a moment.
function writePrivate(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.tmp`;
  fs.rmSync(temp, { force: true });
  const fd = fs.openSync(temp, 'wx', 0o600);
  try { fs.writeFileSync(fd, text); } finally { fs.closeSync(fd); }
  try { fs.chmodSync(temp, 0o600); } catch { /* the system has no such modes */ }
  fs.renameSync(temp, file);
}
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
// 2026-12-13 (owner, rule 3): the free reading of the owner's words (negations, time spans, questions, words that take a
// decline back) is gone. Only one of these clear, lasting declines, as the owner's whole message, turns the browser check
// off for the project; any other words change nothing (no decline saved, no account removed).
export const DECLINES = Object.freeze([
  'skip the browser check for this project',
  'no browser check for this project',
  'don\'t run the browser check in this project',
  'do not run the browser check in this project',
  'لا تشغل فحص المتصفح في هذا المشروع',
  'لا فحص للمتصفح في هذا المشروع',
]);
// The words as compared: case, curly quotes, spaces and one closing "." or "!" aside. A "?" stays: a question never matches.
const declineKey = (s) => String(s || '').normalize('NFC').replace(/[‘’]/g, '\'').replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '').trim().toLowerCase();
/** Whether the words are one of DECLINES, whole. */
export function declines(words) {
  const said = declineKey(words);
  return Boolean(said) && DECLINES.some((d) => declineKey(d) === said);
}
// The list as the owner may type it, for the refusal and the plan's question.
export const declineList = () => DECLINES.map((d) => `"${d[0].toUpperCase()}${d.slice(1)}."`).join(', ');
/** The record `accounts` saves: { record, notes }. The url decides: another url starts a new record (its accounts are
 *  typed only at their own address); the same url keeps the saved sign-in page, the signed-in marker and the other roles.
 *  2026-12-13 (owner, rule 4): `signedInText` (a text) or `signedIn` (a CSS selector) is the signed-in marker, asked with
 *  the accounts; a new one replaces the saved one. Without any, a note says every row will read "sign-in not proven". */
export function accountsRecord(old, { url, roles, loginPath, signedIn, signedInText }, env = process.env) {
  if (!/^https?:\/\/[^\s/]+/.test(String(url || ''))) throw usage('accounts needs --url <the app\'s address> (http://localhost:3000): its passwords are typed only there');
  if (loginInUrl(url)) throw usage(`--url ${LOGIN_IN_URL}`);
  if (!roles.length) throw usage('accounts needs one --role "<Role>=<user>" per role, each with --password-env <VAR> (preferred) or --password <value> right after it');
  const base = String(url).replace(/\/+$/, '');
  const keep = old && !declinedIn(old) && typeof old.url === 'string' && old.url.replace(/\/+$/, '') === base ? old : null;
  const notes = [];
  // 2026-12-12 (Codex re-check, PR 111 F9): the old record's address is printed only when it holds no login.
  if (old && !declinedIn(old) && !keep) notes.push(`the old record named ${old.url ? shownUrl(old.url) : 'no address'}: its accounts are dropped (they belong to that address)`);
  if (old && declinedIn(old)) notes.push('the owner\'s earlier decline is replaced by these accounts');
  const record = { url: base };
  const login = keep && keep.login && typeof keep.login === 'object' ? { ...keep.login } : {};
  if (loginPath !== undefined) {
    if (!String(loginPath).startsWith('/')) throw usage('--login-path is the sign-in page\'s path, starting with /');
    login.path = String(loginPath);
  }
  if (signedIn !== undefined && signedInText !== undefined) throw usage('give one signed-in marker: --signed-in-text "<text>" or --signed-in "<CSS selector>", not both');
  for (const [key, v, opt] of [['signedIn', signedIn, '--signed-in'], ['signedInText', signedInText, '--signed-in-text']]) {
    if (v === undefined) continue;
    if (!String(v).trim()) throw usage(`${opt} is ${key === 'signedIn' ? 'a CSS selector' : 'a text'} shown only once signed in, not empty`);
    delete login.signedIn; delete login.signedInText;
    login[key] = String(v).trim();
  }
  if (Object.keys(login).length) record.login = login;
  if (keep && keep.language) record.language = keep.language;
  record.accounts = { ...(keep && keep.accounts && typeof keep.accounts === 'object' ? keep.accounts : {}) };
  const seen = new Set();
  for (const r of roles) {
    const eq = String(r.spec).indexOf('=');
    const role = eq > 0 ? String(r.spec).slice(0, eq).trim() : '';
    const user = eq > 0 ? String(r.spec).slice(eq + 1).trim() : '';
    if (!role || !user) throw usage('--role is "<Role>=<user name>", the role as the ticket names it (Teacher=teacher@example.test)');
    if (seen.has(role)) throw usage(`the role ${role} is given twice`);
    seen.add(role);
    if (r.passwordEnv === undefined && r.password === undefined) throw usage(`the role ${role} has no password: give --password-env <VAR> (preferred) or --password <value> right after its --role`);
    if (r.passwordEnv !== undefined) {
      if (!ENV_NAME.test(r.passwordEnv)) throw usage(`--password-env for the role ${role} is the name of an environment variable (letters, digits and _), not the password`);
      record.accounts[role] = { user, passwordEnv: r.passwordEnv };
      if (!env[r.passwordEnv]) notes.push(`the variable ${r.passwordEnv} is empty in this shell: set it before the browser check runs`);
    } else {
      if (!r.password) throw usage(`the role ${role} has an empty --password`);
      record.accounts[role] = { user, password: r.password };
    }
  }
  if (!markerOf(record.login)) notes.push(`no signed-in marker is saved: every row will read "${NOT_PROVEN}no marker saved" until one is; ask the owner for a text shown only once signed in (${MARKER_RULE}) and save it with --signed-in-text "<text>" (or --signed-in "<CSS selector>")`);
  return { record, notes };
}
// The signed-in marker of a site file's login: { text } or { css }, or null when none is saved.
const markerOf = (login) => (login && typeof login === 'object'
  ? (typeof login.signedInText === 'string' && login.signedInText.trim() ? { text: login.signedInText.trim() }
    : typeof login.signedIn === 'string' && login.signedIn.trim() ? { css: login.signedIn.trim() } : null)
  : null);
// 2026-12-13 (Codex re-check r2, PR 111 F3): the one rule for a marker text, said where the owner is asked (steps.mjs)
// and where it is saved; checkRow matches it so (Playwright's exact match: case counts, spaces collapsed).
export const MARKER_RULE = 'the whole text of one element, letter for letter (spaces aside), such as "Sign out"; a longer text that holds it, such as "Not signed in", does not count';
const markerWords = (m) => (m.text ? `the text "${m.text}" (${MARKER_RULE})` : `the element ${m.css}`);
export const NOT_PROVEN = 'sign-in not proven — ';
// One account in words for the owner: the role, the user name and where its password comes from, never the password.
const accountWords = (role, a) => `${role}: ${a.user} (${a.passwordEnv !== undefined ? `password from the variable ${a.passwordEnv}` : `a saved test password${process.platform === 'win32' ? '' : ', readable by you only'}`})`;
function parseAccounts(argv) {
  const o = { roles: [], none: false };
  const VALUE = new Set(['--repo', '--url', '--site', '--words', '--transcript', '--login-path', '--signed-in', '--signed-in-text']);
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--none') { o.none = true; continue; }
    // Review note 5: the stray word is never echoed (it can be the tail of a password typed with a space).
    if (!k.startsWith('--')) throw usage(`accounts takes a value only right after its option (word ${i + 1} is not); quote a value that holds a space`);
    // 2026-12-12 (Codex review PR 111 F8): `--password=<value>` was echoed whole. An unknown word is named by its place
    // only: it can hold a password.
    if (!VALUE.has(k) && !['--role', '--password-env', '--password'].includes(k)) throw usage(`accounts has no option at word ${i + 1} (not shown: it can hold a password)${k.includes('=') ? '; give each value as the next word, never after "="' : ''}. Its options: --repo, --url, --role, --password-env, --password, --signed-in-text, --signed-in, --login-path, --site, --none, --words, --transcript`);
    if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) throw usage(`${k} needs a value`);
    const v = argv[++i];
    if (VALUE.has(k)) { o[k.slice(2)] = v; continue; }
    if (k === '--role') { o.roles.push({ spec: v }); continue; }
    const last = o.roles[o.roles.length - 1];
    if (!last || last.password !== undefined || last.passwordEnv !== undefined) throw usage(`${k} goes right after the --role it belongs to, once per role`);
    if (k === '--password-env') last.passwordEnv = v; else last.password = v;
  }
  return o;
}
async function accounts(argv, env = process.env) {
  const o = parseAccounts(argv);
  const repo = o.repo ? path.resolve(o.repo) : process.cwd();
  const dest = accountsDestination(siteFile(repo, o.site, env), repo);
  if (dest.why) throw usage(dest.why);
  const sf = dest.file;
  const old = readJson(sf);
  if (o.none) {
    if (o.roles.length || o.url !== undefined || o['login-path'] !== undefined || o['signed-in'] !== undefined || o['signed-in-text'] !== undefined) throw usage('--none takes no --url, --role, --login-path or signed-in marker: it saves the owner\'s decline only');
    const words = String(o.words || '').replace(/\s+/g, ' ').trim();
    if (!words) throw usage('--none needs --words "<the owner\'s words>": only the owner declines the browser check');
    // 2026-12-13 (owner, rule 3): only a listed decline, as the owner's whole message, is saved; anything else changes
    // nothing. The words are checked against the list first, then as his whole newest typed message (notes.mjs ownerSaid,
    // WHOLE_MESSAGE; a question-dialog answer of exactly these words counts too). A later message takes nothing back.
    if (!declines(words)) throw usage(`not saved — the words are not one of the fixed declines (${declineList()}): nothing changes and the saved accounts stay`);
    // Only the owner's own typed words count (a file, a page or a tool result never does): notes.mjs reads the session log.
    let said = null;
    try {
      const { ownerSaid, WHOLE_MESSAGE } = await import('./notes.mjs');
      said = ownerSaid(words, o.transcript ? { transcript: path.resolve(o.transcript) } : { repo }, WHOLE_MESSAGE);
    } catch { said = null; }
    if (said !== true) throw usage(`not saved — ${said === false ? 'these words are not the owner\'s whole newest message' : 'no session log of the owner\'s messages could be read'}; only his own whole message declines the browser check, and nothing changes`);
    writePrivate(sf, JSON.stringify({ declined: { words, at: new Date().toISOString() } }, null, 2) + '\n');
    return [`BROWSER ACCOUNTS: none — the owner declined the browser check for ${repoName(repo)}; saved, not asked again${old && !declinedIn(old) ? ' (the saved accounts were removed)' : ''}`,
      `  file: ${slash(sf)} (outside the repository)`];
  }
  if (o.words !== undefined || o.transcript !== undefined) throw usage('--words goes with --none only');
  const { record, notes } = accountsRecord(old, { url: o.url, roles: o.roles, loginPath: o['login-path'], signedIn: o['signed-in'], signedInText: o['signed-in-text'] }, env);
  writePrivate(sf, JSON.stringify(record, null, 2) + '\n');
  const marker = markerOf(record.login);
  return [`BROWSER ACCOUNTS: saved for ${repoName(repo)} — ${record.url}; ${Object.entries(record.accounts).map(([r, a]) => accountWords(r, a)).join('; ')}${marker ? `; signed in when ${markerWords(marker)} shows` : ''}`,
    `  file: ${slash(sf)} (outside the repository)`, ...notes.map((n) => `  NOTE: ${n}`)];
}

// ---- the rows ------------------------------------------------------------------------------------------------

// One row per page, role and language, in plan order.
export function rowsOf(plan) {
  const rows = [];
  for (const page of plan.pages) for (const role of plan.roles) for (const lang of plan.languages) rows.push({ page, role, lang });
  return rows;
}
// The texts a row must show: per line, the texts for that row's language.
export function textsFor(plan, row) {
  const out = [];
  for (const l of plan.lines) {
    if (l.pages && !l.pages.includes(row.page)) continue;
    if (l.roles && !l.roles.includes(row.role)) continue;
    const texts = Array.isArray(l.see) ? l.see : row.lang && l.see[row.lang] ? l.see[row.lang] : null;
    if (texts) out.push({ id: l.id, texts });
  }
  return out;
}
const safe = (s) => String(s || 'all').replace(/^\/+/, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'root';
// A short hash of the page keeps two pages apart that read the same once cleaned (/a/b and /a-b, review round).
const tag = (s) => { let h = 2166136261; for (const ch of String(s)) h = Math.imul(h ^ ch.codePointAt(0), 16777619) >>> 0; return h.toString(16).padStart(8, '0').slice(0, 6); };
export const shotName = (row) => `${safe(row.page)}-${tag(row.page)}-${safe(row.role)}${row.lang ? '-' + safe(row.lang) : ''}.png`;
// A row passes when the page loaded, no console error, no failed request, every ticket line was seen, and its
// screenshot was saved (review round: a failed capture left a passing row with a path to nothing).
export const rowPassed = (r) => r.loaded && !r.consoleErrors.length && !r.failedRequests.length && r.lines.every((l) => l.seen) && Boolean(r.screenshot);
// Every saved password, hidden in a text the run records (a page that logs or sends it, review round).
// 2026-12-12 (Codex review PR 111 F13): a password under 3 characters stayed in the text. Every password of any length is
// hidden now, in one pass, longest first, so a short one never cuts into a longer one or into the [hidden] mark.
export function redact(text, secrets) {
  const all = [...new Set((secrets || []).filter((x) => x !== undefined && x !== null).map(String).filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!all.length) return String(text);
  return String(text).replace(new RegExp(all.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g'), '[hidden]');
}
// Every saved password of the site file, and the role's own (a site object without `secrets` gives the role's only).
const secretsOf = (site, roles = []) => {
  const out = typeof site.secrets === 'function' ? [...site.secrets()] : [];
  for (const r of roles) { try { out.push(site.secret(r)); } catch { /* no such account */ } }
  return out;
};
// The path of an address, without a trailing slash, its query or its fragment.
const pathOf = (u) => { try { return new URL(u).pathname.replace(/\/+$/, '') || '/'; } catch { return ''; } };
// An address as the receipt keeps it: origin and path only (no query or fragment, so no token).
const place = (u) => { try { const x = new URL(u); return x.origin + x.pathname; } catch { return ''; } };
// What tells one page's address from another: origin, path, query, and a fragment that is a route ("#/orders"), not a place
// on the page.
const addressOf = (u) => { try { const x = new URL(u); return x.origin + x.pathname + x.search + (/^#!?\//.test(x.hash) ? x.hash : ''); } catch { return String(u); } };
// Whether an address gives a value the plan's page asks for another value ("?tab=open" for "?tab=closed"). A name that is not
// there any more is no other value: an app may read "?welcome=1" once and take it away.
const otherValue = (asked, u) => { try { const now = new URL(u).searchParams; return [...new URL(asked).searchParams].some(([k, v]) => now.has(k) && !now.getAll(k).includes(v)); } catch { return true; } };
// 2026-12-23 (last read of 1.6.5): "#/closed" that went on to "#/open" passed with the texts of the open page. When the plan's
// page names such a route, its path must be the one that is open, and its values are judged as the query's are.
const routeOf = (u) => { try { const x = new URL(u); return /^#!?\//.test(x.hash) ? new URL(x.hash.replace(/^#!?/, ''), 'http://route') : null; } catch { return null; } };
const otherRoute = (asked, u) => { const want = routeOf(asked), now = routeOf(u); return Boolean(want) && (!now || pathOf(now) !== pathOf(want) || otherValue(want, now)); };

// The short table for the final report. A password never reaches it: the row holds the role, never the account.
export function tableText(results) {
  const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\s+/g, ' ').slice(0, 120);
  const out = ['| page | role | language | loaded | console errors | failed requests | ticket lines seen | screenshot |', '|---|---|---|---|---|---|---|---|'];
  for (const r of results) {
    const lines = r.lines.length ? r.lines.map((l) => `${l.id} ${l.seen ? '✓' : '✗ ' + cell(l.missing.join(', '))}`).join(' · ') : '–';
    out.push(`| ${cell(r.page)} | ${cell(r.role)} | ${r.lang || '–'} | ${r.loaded ? '✓' : '✗ ' + cell(r.why || '')} | ${r.consoleErrors.length ? `${r.consoleErrors.length}: ${cell(r.consoleErrors[0])}` : '0'} | ${r.failedRequests.length ? `${r.failedRequests.length}: ${cell(r.failedRequests[0])}` : '0'} | ${lines} | ${slash(r.screenshot || '–')} |`);
  }
  const failed = results.filter((r) => !rowPassed(r)).length;
  out.push('', `BROWSER CHECK: ${results.length} row(s), ${failed} failed${failed ? ' — fix each failed row, or write it as a note with the reason; it stays in the report' : ''}`);
  return out.join('\n') + '\n';
}

// 2026-12-12 (PR 3, D8): the owner's own check in the browser, after a finished run. The link, each role with its user
// name and where its password comes from (never the password), and up to 3 lines to check: the failed rows first, then
// the ticket lines that name something visible, each at the first row where it is looked for.
export const HANDOFF = 'FOR YOUR CHECK:';
export function handoffText({ base, plan, site, results = [] }) {
  const lang = (r) => (r.lang ? ` (${r.lang})` : '');
  const where = (r) => `${r.page} as ${r.role}${lang(r)}`;
  // 2026-12-12 (Codex re-check, PR 111 N11): the whole block was hidden, so a password "0" broke the link
  // (http://localhost:3[hidden][hidden][hidden]/home). The link and the account lines are Sanad's own and stay whole;
  // only what the run captured and the texts looked for are hidden, every account's password (F11), before any cut.
  const hide = (s) => redact(s, secretsOf(site, plan.roles));
  const cut = (s) => hide(String(s)).replace(/\s+/g, ' ').trim().slice(0, 100);
  const pages = plan.pages.slice(1, 4);
  const out = [HANDOFF, `  open: ${base}${plan.pages[0]}${pages.length ? ` (then ${pages.join(', ')}${plan.pages.length > 4 ? `, and ${plan.pages.length - 4} more` : ''})` : ''}`];
  for (const role of plan.roles) out.push(`  sign in as ${role}: ${site.user(role)} — password: ${site.from(role)}`);
  const checks = [];
  for (const r of results.filter((x) => !rowPassed(x))) {
    const why = r.why || r.consoleErrors[0] || r.failedRequests[0] || (r.lines.find((l) => !l.seen) || { missing: [] }).missing.map((t) => `"${t}" not seen`).join(', ') || 'no screenshot';
    checks.push(`${where(r)}: the browser run failed here (${cut(why)}); look at it yourself`);
  }
  for (const l of plan.lines) {
    const row = rowsOf(plan).find((r) => textsFor(plan, r).some((t) => t.id === l.id));
    if (row) checks.push(`${where(row)}: you see ${textsFor(plan, row).find((t) => t.id === l.id).texts.map((t) => `"${hide(t)}"`).join(' and ')} (${l.id})`);
  }
  if (!checks.length) checks.push(`${plan.pages[0]} as ${plan.roles[0]}: the page opens with no error message`);
  checks.slice(0, 3).forEach((c, i) => out.push(`  ${i + 1}. ${c}`));
  return out.join('\n') + '\n';
}

// ---- the browser ---------------------------------------------------------------------------------------------

// playwright-core from Sanad's own folder, or null with the reason.
export function loadPlaywright(env = process.env) {
  const dir = toolDir(env);
  try { return { pw: createRequire(path.join(dir, 'package.json'))('playwright-core'), dir }; } catch {
    return { pw: null, dir, why: `no browser tool in Sanad's folder ${slash(dir)} — run: node ${word(fileURLToPath(import.meta.url))} setup` };
  }
}
// The installed Edge, else Chrome. Never a downloaded browser.
export async function launch(pw, channels = ['msedge', 'chrome']) {
  const tried = [];
  for (const channel of channels) {
    try { return { browser: await pw.chromium.launch({ channel, headless: true }), channel }; } catch (e) { tried.push(`${channel}: ${String(e.message).split('\n')[0]}`); }
  }
  return { browser: null, why: `no Edge or Chrome could start on this PC (${tried.join('; ')})` };
}

const SAME = (base, u) => { try { return new URL(u).origin === new URL(base).origin; } catch { return false; } };

// ---- the sign-in form, found when no selectors are saved (PR 3, D8) --------------------------------------------

// Run in the page: marks each input and button with data-sanad-login="<n>" and describes it. The marks stay on the
// page, so the chosen boxes are named by them.
const MARK_FIELDS = () => {
  const forms = Array.from(document.forms);
  return Array.from(document.querySelectorAll('input, button')).map((el, n) => {
    el.setAttribute('data-sanad-login', String(n));
    const box = el.getBoundingClientRect();
    const st = window.getComputedStyle(el);
    return { n, tag: el.tagName.toLowerCase(), type: (el.getAttribute('type') || '').toLowerCase(), name: el.getAttribute('name') || '', id: el.id || '',
      autocomplete: (el.getAttribute('autocomplete') || '').toLowerCase(), form: el.form ? forms.indexOf(el.form) : -1,
      visible: box.width > 0 && box.height > 0 && st.visibility !== 'hidden' && st.display !== 'none' && !el.disabled,
      text: String(el.textContent || el.getAttribute('value') || '').trim().slice(0, 40) };
  });
};
const USER_TYPES = new Set(['', 'text', 'email', 'tel']);
const USERISH = /user|email|e-mail|login|mail|account|name/i;
const SIGN_IN_WORDS = /sign\s*in|log\s*in|login|continue|submit|دخول|تسجيل/i;
export const markOf = (n) => `[data-sanad-login="${n}"]`;
/** From the page's described inputs and buttons: { user, password, submit } (their marks' numbers), or null. A sign-in
 *  form holds exactly one shown password box (two are a new password and its repeat: a sign-up or change form); the
 *  user box is a shown text, email or tel box before it in the same form; the submit is that form's button. */
export function findLogin(fields) {
  const c = loginChoice(fields);
  return c.found || null;
}
// 2026-12-12 (Codex review PR 111 F14): a sign-up form before the sign-in form was chosen, and its "Create account"
// clicked. Now every candidate form is found: more than one, or a button that reads like sign-up, is not clear, and
// nothing is typed or sent.
// 2026-12-12 (Codex re-check, PR 111 N10): "Sign in as a registered user" read as a sign-up through "register". Whole
// words now: "registered" is a user who has an account, not a sign-up.
const SIGN_UP_WORDS = /sign\s*up|\bregister\b|\bregistration\b|\bcreate\b|new\s+account|إنشاء|حساب\s+جديد/i;
// 2026-12-12 (Codex re-check, PR 111 F14): "Reset password" before "Sign in" in one form was the button clicked. A button
// that reads like another action is never the one sent, and a button that reads like signing in comes first.
const OTHER_ACTION = /\breset\b|\bforgot|\brecover|\bcancel\b|\bback\b|\bshow\b|\bhide\b|\bclear\b|نسيت|استعادة|إلغاء/i;
/** { found: { user, password, submit } } for one clear sign-in form, { unclear: <why> }, or {} for no form. */
export function loginChoice(fields) {
  const shown = (Array.isArray(fields) ? fields : []).filter((f) => f && f.visible && Number.isInteger(f.n));
  const isPw = (f) => f.tag === 'input' && f.type === 'password';
  const isSubmit = (f) => (f.tag === 'input' && (f.type === 'submit' || f.type === 'image'))
    || (f.tag === 'button' && (f.type === 'submit' || (f.type === '' && f.form >= 0) || (f.type === 'button' && SIGN_IN_WORDS.test(f.text))));
  const found = [];
  for (const pw of shown.filter(isPw)) {
    if (pw.autocomplete === 'new-password') continue;
    const same = shown.filter((f) => f.form === pw.form);
    if (same.filter(isPw).length !== 1) continue;
    const before = same.filter((f) => f.n < pw.n && f.tag === 'input' && USER_TYPES.has(f.type));
    const user = before.find((f) => /\b(username|email)\b/.test(f.autocomplete)) || before.find((f) => f.type === 'email')
      || before.filter((f) => USERISH.test(`${f.name} ${f.id}`)).pop() || before[before.length - 1];
    const buttons = same.filter((f) => isSubmit(f) && !OTHER_ACTION.test(f.text));
    const pick = (list) => list.find((f) => f.n > pw.n) || list[0];
    const submit = pick(buttons.filter((f) => SIGN_IN_WORDS.test(f.text))) || pick(buttons);
    if (user && submit) found.push({ user: user.n, password: pw.n, submit: submit.n, label: String(submit.text || '') });
  }
  if (!found.length) return {};
  if (found.length > 1) return { unclear: `${found.length} forms each look like a sign-in form` };
  if (SIGN_UP_WORDS.test(found[0].label)) return { unclear: `its button reads "${found[0].label.slice(0, 40)}", a sign-up` };
  const { user, password, submit } = found[0];
  return { found: { user, password, submit } };
}
// The selectors to sign in with: the saved ones, else the form found on the page; { why } when none is found.
// `hide`: hides the passwords in what the page gave (its path, a button's words); the rest of the reason is Sanad's own.
async function loginForm(page, login, timeoutMs, hide = (s) => s) {
  if (login && login.user && login.password && login.submit) return { user: login.user, password: login.password, submit: login.submit };
  await page.waitForSelector('input[type="password"]', { state: 'visible', timeout: Math.min(timeoutMs, 10000) }).catch(() => null);
  const fields = await page.evaluate(MARK_FIELDS).catch(() => []);
  const { found, unclear } = loginChoice(fields);
  const at = hide(pathOf(page.url())) || 'the page';
  if (unclear) return { why: `the sign-in form at ${at} is not clear (${hide(unclear)}): nothing typed or sent; save the login selectors in the site file` };
  if (!found) return { why: `no sign-in form found at ${at} (one password box, a user box before it and its button): save login.path, or the login selectors, in the site file` };
  return { user: markOf(found.user), password: markOf(found.password), submit: markOf(found.submit) };
}

// 2026-12-22 (owner, 1.6.5): "The browser check waits for nothing, and also misses late text." A page that polls or keeps
// live updates never has a quiet network, so every row waited its full 5 s and 15 s; and Playwright's isVisible answers at
// once (its timeout is ignored), so a text shown a moment later read "not seen". Now a row waits for what it looks for:
//   - signed out: each page is watched for the marker for WATCH_MS, always, and then until its network was quiet for
//     STILL_MS (what Playwright's networkidle waits for), up to WATCH_LIMIT_MS (the old limit).
//   - signed in: the texts are looked for from the load on, all within one limit for the row (the run's timeout), and on as
//     soon as every text was seen and the network was quiet, or QUIET_MS went by (failed requests, console errors).
// 2026-12-22 (second read of 1.6.5): signed out, only a request made in the first 2 s was waited for: an answer that asked
// again after that could show the marker unseen, and a stranger's page then proved a sign-in. No page can be told from one
// that polls, so a page that polls is watched to the old limit again, as before 1.6.5; signed in it still goes on early.
const LOOK_MS = 100;
const WATCH_MS = 2000;
const STILL_MS = 500;
const WATCH_LIMIT_MS = 5000;
const QUIET_MS = 2000;
const pause = (ms) => new Promise((done) => { setTimeout(done, ms); });

// One row in a fresh context: sign in as the role, set the language, open the page, record.
async function checkRow(browser, base, site, plan, row, shotDir, timeoutMs) {
  const r = { ...row, loaded: false, why: '', consoleErrors: [], failedRequests: [], lines: [], screenshot: '', signedIn: false, opened: place(base + row.page), ended: '' };
  // 2026-12-12 (Codex re-check, PR 111 N11): the whole reason was hidden, so a password "0" turned the site's own address
  // into "localhost:3[hidden][hidden][hidden]". Only what the page or the browser gave is hidden now (its path, a button's
  // words, an error's text, the console, the requests, the texts looked for); Sanad's own words and the site's address
  // stay whole. Every account's password, not only this row's role's (F11).
  const secrets = secretsOf(site, [row.role]);
  const hide = (s) => redact(s, secrets);
  // 2026-12-13 (owner, rule 4): no signed-in marker saved, no proof possible: nothing is opened or typed.
  const marker = markerOf(site.login);
  if (!marker) { r.why = `${NOT_PROVEN}no marker saved`; return r; }
  const context = await browser.newContext({ locale: row.lang || undefined });
  try {
    if (row.lang && site.language) {
      const entries = Object.entries(site.language.localStorage).map(([k, v]) => [k, String(v).replace(/\{lang\}/g, row.lang)]);
      await context.addInitScript((pairs) => { for (const [k, v] of pairs) { try { window.localStorage.setItem(k, v); } catch { /* storage blocked */ } } }, entries);
    }
    const page = await context.newPage();
    page.setDefaultTimeout(timeoutMs);
    let signedIn = false;
    // The browser's own favicon request is no page fault: its "Failed to load resource" line is left out.
    page.on('console', (m) => {
      if (!signedIn || m.type() !== 'error') return;
      const at = (m.location && m.location().url) || '';
      if (/\/favicon\.ico(?:[?#]|$)/.test(at)) return;
      r.consoleErrors.push(m.text() + (at && /Failed to load resource/.test(m.text()) ? ` (${at})` : ''));
    });
    page.on('pageerror', (e) => { if (signedIn) r.consoleErrors.push(String(e.message || e)); });
    page.on('requestfailed', (q) => { if (signedIn) r.failedRequests.push(`${q.method()} ${q.url()} — ${(q.failure() && q.failure().errorText) || 'failed'}`); });
    page.on('response', (s) => { if (signedIn && s.status() >= 400 && SAME(base, s.url())) r.failedRequests.push(`${s.request().method()} ${s.url()} — ${s.status()}`); });
    // The sign-in page: the saved one, else the page itself (an app sends a stranger to its sign-in page).
    const saved = site.login && site.login.path ? site.login.path : '';
    // 2026-12-13 (owner, rule 4 gap): a marker a stranger also sees proves nothing. Before anything is typed, the row's
    // page and then the sign-in page are opened signed out; the marker shown on either is "sign-in not proven".
    // 2026-12-13 (Codex re-check r2, PR 111 F3): "Signed in" was seen in a wrong password's "Not signed in.", a pass. A
    // marker text now counts only as the whole text of one element, letter for letter (MARKER_RULE: Playwright's exact
    // match, case counting, spaces collapsed).
    // 2026-12-13 (Codex re-check r2, PR 111 F4): only the first match was checked, so a hidden copy (a closed mobile menu)
    // hid a shown one, both before and after the sign-in. Every match counts now: any shown one is the marker shown.
    const markerAt = () => (marker.text ? page.getByText(marker.text, { exact: true }) : page.locator(marker.css)).filter({ visible: true }).first();
    const markerShown = async () => {
      try { return Boolean(await markerAt().isVisible()); } catch { return false; }
    };
    // The page's requests still open, and when the last one ended. An event stream never ends, so it is no answer to wait
    // for (Playwright's own networkidle leaves it out too).
    const open = new Set();
    let ended = 0;
    page.on('request', (q) => { if (q.resourceType() !== 'eventsource') open.add(q); });
    for (const ev of ['requestfinished', 'requestfailed']) page.on(ev, (q) => { if (open.delete(q)) ended = Date.now(); });
    const markerWatched = async () => {
      const start = Date.now();
      for (;;) {
        // Read before the look, so the last look comes after the quiet or the limit.
        const now = Date.now();
        const still = now - start >= WATCH_MS && !open.size && now - ended >= STILL_MS;
        const last = still || now - start >= Math.min(timeoutMs, WATCH_LIMIT_MS);
        if (await markerShown()) return true;
        if (last) return false;
        await pause(LOOK_MS);
      }
    };
    for (const u of saved ? [base + row.page, base + saved] : [base + row.page]) {
      open.clear();
      await page.goto(u, { waitUntil: 'load' });
      if (await markerWatched()) { r.why = `${NOT_PROVEN}the marker shows without signing in`; return r; }
    }
    // The password is typed only on the site file's own address (a redirect elsewhere gets none).
    if (!SAME(site.url, page.url())) { r.why = `the sign-in page is not on ${site.url}: no password typed`; return r; }
    const form = await loginForm(page, site.login, timeoutMs, hide);
    if (form.why) { r.why = form.why; return r; }
    // 2026-12-12 (Codex review PR 111 F10): the address was checked once, before the form loaded; a redirect while it
    // loaded got both the user name and the password. The address is checked again right before each box is filled
    // and right before the form is sent.
    const away = () => (SAME(site.url, page.url()) ? '' : `the sign-in page is not on ${site.url}: no password typed`);
    if (away()) { r.why = away(); return r; }
    await page.fill(form.user, site.user(row.role));
    if (away()) { r.why = away(); return r; }
    await page.fill(form.password, site.secret(row.role));
    if (away()) { r.why = `the sign-in page left ${site.url} before it was sent: nothing sent`; return r; }
    await page.click(form.submit);
    // 2026-12-13 (owner, rule 4): the saved signed-in marker, seen within the run's wait, is the only proof of a sign-in.
    // The guesses of rounds r2-r4 (the form gone or back, a new cookie, the address left, the sign-in's 401/403 answer,
    // failure words in the path, a fresh reload) are gone: none of them could tell a wrong password from a right one on
    // every app. A marker not seen is "sign-in not proven", never a pass.
    const seen = await (async () => {
      try { await markerAt().waitFor({ state: 'visible', timeout: timeoutMs }); return true; } catch { return false; }
    })();
    if (!seen) { r.why = `${NOT_PROVEN}marker not seen`; return r; }
    signedIn = true;
    r.signedIn = true;
    const res = await page.goto(base + row.page, { waitUntil: 'load' });
    const from = Date.now(), until = from + timeoutMs;
    const refused = !res ? 'no answer' : res.status() >= 400 ? `status ${res.status()}` : '';
    const notThePage = () => {
      if (refused) return refused;
      // With a found form, a move back to the sign-in page reads as "opened <path>, not the page" below.
      if (saved && page.url().includes(saved)) return 'sent back to sign-in';
      // A redirect to another page (a dashboard with status 200) is not the page (review round).
      if (pathOf(page.url()) !== pathOf(base + row.page)) return `opened ${hide(pathOf(page.url()))}, not the page`;
      if (!SAME(base, page.url())) return `opened ${hide(place(page.url()))}, not the page`;
      if (otherRoute(base + row.page, page.url())) return `opened ${hide(pathOf(page.url()))} with another route after "#", not the page`;
      return otherValue(base + row.page, page.url()) ? `opened ${hide(pathOf(page.url()))} with another query, not the page` : '';
    };
    const wants = textsFor(plan, row);
    const texts = [...new Set(wants.flatMap((w) => w.texts))];
    const found = new Set();
    // 2026-12-22 (second read of 1.6.5): a text shown only during the network wait read "not seen"; a page sent on during the
    // first look passed with the next page's texts; a text that came after the row's limit counted. One loop now, from the
    // load on. The address is read again after every look: a text counts only when the page was still its own and the limit
    // not over, and a page that was sent on starts again with no text seen.
    // 2026-12-22 (third read of 1.6.5): the text of `?tab=open`, shown for a moment while loading, passed the row of
    // `?tab=closed`, as only the path was compared; and a row that failed at its limit passed when the address became the
    // page's during the screenshot. Now any change of the address (addressOf) starts again with no text seen, and once the
    // look is over, or its limit is, the address can only take a pass away. A page that passed and changes its own query while
    // its screenshot is taken is looked at again, within the same limit.
    let at = '', over = false, taken = false;
    const readAddress = () => {   // true: the address and what it says of the page are as they were
      const now = addressOf(page.url());
      let why = notThePage();
      if (!why && r.why && (over || Date.now() > until)) why = r.why;
      if (now === at && why === r.why) return true;
      at = now; r.why = why; found.clear();
      return false;
    };
    const judge = () => {
      readAddress();
      r.loaded = !r.why;
      r.lines = wants.map((want) => {
        const missing = want.texts.filter((t) => !found.has(t));
        return { id: want.id, seen: missing.length === 0, missing };
      });
    };
    const shoot = async () => {
      judge();
      fs.mkdirSync(shotDir, { recursive: true });
      const shot = path.join(shotDir, shotName(row));
      // 2026-12-23 (last read of 1.6.5): when a second one failed, the row passed with the first, of the address before.
      r.screenshot = '';
      await page.screenshot({ path: shot, fullPage: true });
      r.screenshot = shot;   // only once it is saved
    };
    for (;;) {
      readAddress();
      for (const t of texts) {
        if (found.has(t) || (r.why && !refused)) continue;
        // Any shown match counts, not only the first one: a hidden copy (a closed menu) before it hides nothing.
        const shown = await page.getByText(t, { exact: false }).filter({ visible: true }).first().isVisible().catch(() => false);
        if (readAddress() && shown && Date.now() <= until) found.add(t);
      }
      // Answers at once when the network has been quiet since this page's load.
      const quiet = await page.waitForLoadState('networkidle', { timeout: 1 }).then(() => true, () => false);
      const now = Date.now();
      if (now >= until) break;
      const waited = quiet || now - from >= QUIET_MS;
      // Another address is final once that page is quiet: a busy one can yet be sent on (a slow sign-in check).
      const done = refused ? waited : r.why ? quiet : waited && found.size === texts.length;
      if (done && readAddress()) {
        over = Boolean(r.why);
        await shoot();
        taken = readAddress() || Boolean(r.why);
        if (taken) break;
      }
      await pause(Math.max(0, Math.min(LOOK_MS, until - Date.now())));
    }
    over = true;
    if (!taken) await shoot();
    judge();   // the page may have been sent on while the screenshot was taken
    r.ended = hide(place(page.url()));   // the address at the step's end, after every check of it
    return r;
  } catch (e) {
    // The error's text is hidden before it is cut, so a cut never leaves part of a password.
    r.why = r.why || hide(String(e.message || e).split('\n')[0]).slice(0, 160);
    return r;
  } finally {
    await context.close().catch(() => null);
    // 2026-12-12 (Codex review PR 111 F11): every account's password, not only this row's role's.
    r.consoleErrors = r.consoleErrors.map(hide);
    r.failedRequests = r.failedRequests.map(hide);
    // 2026-12-12 (Codex re-check, PR 111 F11): a text looked for and not seen went whole to the table and the saved rows.
    r.lines = r.lines.map((l) => ({ ...l, missing: l.missing.map(hide) }));
  }
}

// The one address of the run, checked before any app is started.
function baseOf({ plan, site, url }) {
  const base = (url || plan.url || site.url || '').replace(/\/+$/, '');
  if (!/^https?:\/\//.test(base)) throw usage('no address: give --url, or url in the plan or the site file');
  if (loginInUrl(base)) throw usage(`the run's address ${LOGIN_IN_URL}`);
  if (!SAME(site.url, base)) throw usage(`the address ${base} is not the site file's address ${site.url}: its accounts are typed only there`);
  return base;
}
export async function runCheck({ plan, site, notes, url, browser, timeoutMs = 15000 }) {
  const base = baseOf({ plan, site, url });
  const shotDir = path.join(notes, 'browser');
  const results = [];
  for (const row of rowsOf(plan)) results.push(await checkRow(browser, base, site, plan, row, shotDir, timeoutMs));
  return results;
}

// ---- the app ----------------------------------------------------------------------------------------------------

const START_LIMIT_MS = Number(process.env.SANAD_APP_START_LIMIT_MS) || 180000;   // the whole start, the app's restart included
// Starts the app for this run: { ready } (what it printed) or { why }. With a test machine set up for it, remote-web.sh
// puts this folder's code there and starts it; without one the app must answer at the address already.
// 2026-12-11 (owner, PR 1 item 3): "Sanad uses the second PC only when I type in plain English that I want it, and only
// for that task." The second PC starts the app only when the owner asked for it in this task (second-pc.mjs, loaded
// lazily); a saved sanad.remoteHost alone leaves the app to this PC. `notes`: the task's notes folder (default: the
// task pointer's).
export async function startApp({ repo, base, running = false, env = process.env, notes }) {
  const conf = (k) => { try { return execFileSync('git', ['-C', repo, 'config', '--get', k], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim(); } catch { return ''; } };
  const asked = async () => {
    try { const tools = await remoteTool('second-pc.mjs'); return Boolean(tools) && tools.secondPc(repo, { notes, env }).on; } catch (e) { process.stderr.write(faultLine(e) + '\n'); return false; }
  };
  if (!running && conf('sanad.remoteWebUp') && await asked()) {
    const web = env.SANAD_REMOTE_WEB || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../scripts/remote/remote-web.sh');
    let bash;
    try { bash = gitBash().exe; } catch (e) { return { why: `the app did not start: ${e.message}` }; }
    const r = spawnSync(bash, [web, 'start'], { cwd: repo, env: bashEnv(env), encoding: 'utf8', windowsHide: true, timeout: START_LIMIT_MS });
    if (r.error && r.error.code === 'ETIMEDOUT') return { why: `the app did not start: no answer after ${START_LIMIT_MS / 60000} minutes (${(String(r.stdout || '').trim().split(/\r?\n/).pop() || 'it printed nothing').slice(0, 200)})` };
    const said = `${r.stdout || ''}${r.stderr || ''}`.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const ready = said.find((l) => l.startsWith('READY '));
    if (r.status === 0 && ready) {
      const at = (/https?:\/\/\S+/.exec(ready) || [''])[0];
      // The accounts record may name another port, where an older copy of the app can still answer.
      if (at && new URL(at).port !== new URL(base).port) return { why: `the app started at ${at}, and the accounts record names ${base}: make them the same address` };
      return { ready: said.join('\n') };
    }
    const reason = said.find((l) => /^(?!NOTE\b)[A-Z][A-Z-]+\??:/.test(l)) || said[said.length - 1] || String((r.error && r.error.message) || `exit ${r.status}`);
    return { why: `the app did not start: ${reason.slice(0, 300)}` };
  }
  try { const a = await fetch(base, { redirect: 'manual', signal: AbortSignal.timeout(5000) }); return a.status >= 500 ? { why: `the app answers ${a.status} at ${base}` } : { ready: '' }; } catch { return { why: `the app does not answer at ${base}` }; }
}

// ---- setup ---------------------------------------------------------------------------------------------------

export function setup(env = process.env) {
  const dir = toolDir(env);
  fs.mkdirSync(dir, { recursive: true });
  const pkg = path.join(dir, 'package.json');
  if (!fs.existsSync(pkg)) fs.writeFileSync(pkg, JSON.stringify({ name: 'sanad-browser-check', private: true, description: "Sanad's own browser tool (browser-check.mjs); never part of a project", dependencies: { 'playwright-core': PLAYWRIGHT_VERSION } }, null, 2) + '\n');
  // One fixed command line (no value from outside): the shell finds npm on every system. Tests name a script in
  // SANAD_NPM: it is run with Node in place of npm, with the same arguments (as SANAD_GH in pr-watch.mjs).
  const args = ['install', '--no-fund', '--ignore-scripts', '--save-exact', `playwright-core@${PLAYWRIGHT_VERSION}`];
  const r = env.SANAD_NPM
    ? spawnSync(process.execPath, [path.resolve(env.SANAD_NPM), ...args], { cwd: dir, env, encoding: 'utf8', windowsHide: true, timeout: 600000 })
    : spawnSync(`npm ${args.join(' ')}`, { cwd: dir, encoding: 'utf8', shell: true, windowsHide: true, timeout: 600000 });
  if (r.status !== 0) throw new Error(`npm install failed in ${slash(dir)}:\n${(r.stdout || '') + (r.stderr || '')}`.slice(0, 2000));
  return dir;
}

// ---- the command line ----------------------------------------------------------------------------------------

function parse(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (!k.startsWith('--')) { o._.push(k); continue; }
    // 2026-12-12 (Codex review PR 111 F8): `--name=<value>` was echoed whole; such a word is named by its place only.
    if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) throw usage(`${/^--[A-Za-z][A-Za-z-]*$/.test(k) ? k : `the option at word ${i + 1} (not shown: it can hold a password; give each value as the next word, never after "=")`} needs a value`);
    o[k.slice(2)] = argv[++i];
  }
  return o;
}
async function main(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === 'accounts') { process.stdout.write((await accounts(rest)).join('\n') + '\n'); return 0; }
  const o = parse(rest);
  if (cmd === 'setup') { const dir = setup(); process.stdout.write(`BROWSER TOOL: playwright-core ${PLAYWRIGHT_VERSION} in ${slash(dir)} (drives the installed Edge or Chrome; no browser downloaded)\n`); return 0; }
  if (cmd === 'status') {
    const { pw, dir, why } = loadPlaywright();
    if (!pw) { process.stdout.write(`${NOT_DONE}${why}\n`); return 3; }
    const { browser, channel, why: noBrowser } = await launch(pw);
    if (!browser) { process.stdout.write(`${NOT_DONE}${noBrowser}\n`); return 3; }
    await browser.close();
    process.stdout.write(`BROWSER TOOL: ready — ${slash(dir)}, browser ${channel}\n`);
    return 0;
  }
  if (cmd !== 'run') throw usage('give one of setup, accounts, status, run');
  if (!o.notes) throw usage('run needs --notes <dir>');
  const notes = path.resolve(o.notes);
  // Review round (2026-11-25): a run that ended NOT DONE, with a usage error or a crash left an older passing result in
  // the notes, which read as this run's. Every run first takes the old result away; a run that does not finish leaves
  // its own NOT DONE line in browser.md.
  try { fs.rmSync(path.join(notes, 'browser.json'), { force: true }); } catch { /* none */ }
  const notDone = (why) => {
    const line = `${NOT_DONE}${why}`;
    try { fs.mkdirSync(notes, { recursive: true }); fs.writeFileSync(path.join(notes, 'browser.md'), line + '\n'); } catch { /* the line still prints */ }
    return line;
  };
  const repo = o.repo ? path.resolve(o.repo) : process.cwd();
  const sf = siteFile(repo, o.site);
  // The accounts record first: without it nothing else is asked, read or started.
  if (!fs.existsSync(sf)) { process.stdout.write(notDone(`no accounts record for ${repoName(repo)}`) + '\n'); return 3; }
  // The owner's saved decline: nothing else is read or started either (PR 3, D8).
  if (declinedIn(readJson(sf))) { process.stdout.write(notDone(declineLine(repo).slice(NOT_DONE.length)) + '\n'); return 3; }
  let plan, site, base, planSha, stepsSha;
  try {
    const planFile = o.plan ? path.resolve(o.plan) : path.join(notes, 'browser-plan.json');
    if (!fs.existsSync(planFile)) throw usage(`no plan: write ${slash(planFile)} from the ticket (pages, roles, languages, the lines that name something visible)`);
    const planText = fs.readFileSync(planFile, 'utf8');
    plan = readPlan(planText);
    planSha = sha256(planText);
    stepsSha = shaOf(o['steps-file'] ? path.resolve(o['steps-file']) : path.join(notes, 'try-it-steps.json'));
    site = readSite(fs.readFileSync(sf, 'utf8'), plan.roles);
    base = baseOf({ plan, site, url: o.url });
  } catch (e) { notDone(e.message); throw e; }
  // The tool, installed here when it is missing (PR 3, D8): the same install as `setup`.
  let { pw, dir: tools, why } = loadPlaywright();
  if (!pw) {
    try {
      setup();
      process.stdout.write(`BROWSER TOOL: installed playwright-core ${PLAYWRIGHT_VERSION} in ${slash(tools)} (drives the installed Edge or Chrome; no browser downloaded)\n`);
      ({ pw, why } = loadPlaywright());
    } catch (e) {
      const said = String(e.message || e).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      why = `no browser tool in Sanad's folder ${slash(tools)}: its install failed (${(said[said.length - 1] || 'no reason given').slice(0, 200)}) — run: node ${word(fileURLToPath(import.meta.url))} setup`;
    }
  }
  if (!pw) { process.stdout.write(notDone(why) + '\n'); return 3; }
  const { browser, channel, why: noBrowser } = await launch(pw);
  if (!browser) { process.stdout.write(notDone(noBrowser) + '\n'); return 3; }
  let results;
  // The code the app serves: read before its start, so an edit during the run makes the result one of other code.
  const tree = workTreeId(repo);
  try {
    const app = await startApp({ repo, base, running: Boolean(o.url), notes });
    if (app.why) { process.stdout.write(notDone(app.why) + '\n'); return 3; }
    if (app.ready) process.stdout.write(app.ready + '\n');
    results = await runCheck({ plan, site, notes, url: o.url, browser });
  } catch (e) { notDone(e.message); throw e; } finally { await browser.close().catch(() => null); }
  const table = tableText(results);
  const handoff = handoffText({ base, plan, site, results });
  fs.writeFileSync(path.join(notes, 'browser.md'), `Browser check (${channel}), accounts from ${slash(sf)}\n\n` + table + '\n' + handoff);
  fs.writeFileSync(path.join(notes, 'browser.json'), JSON.stringify({ at: new Date().toISOString(), tree, channel, planSha, stepsSha, rows: results.map((r) => ({ ...r, saw: r.lines.every((l) => l.seen), passed: rowPassed(r) })) }, null, 2) + '\n');
  process.stdout.write(`Browser: ${channel} · accounts: the site file ${slash(sf)} (no password is shown)\n` + table + '\n' + handoff);
  return results.every(rowPassed) ? 0 : 1;
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => {
    process.stderr.write(`BROWSER-CHECK: ${e.message}\n`);
    process.exitCode = e instanceof UsageError ? 2 : 1;
  });
}
