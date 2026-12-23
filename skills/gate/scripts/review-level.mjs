#!/usr/bin/env node
// review-level.mjs — the level of a PR review, picked from the diff by fixed rules, and what each level runs.
//
// 2026-12-15 (owner, 1.6.0 items 1 to 4): "The bot reviews a teammate's PR with Sanad's full review path. Measured on
// real PRs: about 20 minutes for a medium PR and 34 for a big one." The owner's rules:
//   1. Three levels, picked by the tool from the diff, never by free text: small (at most 100 lines of real code and 8
//      files), medium (at most 400 lines and 30 files), full (anything larger). A change that touches a risky area (auth,
//      payments, permissions, secrets, migrations, public API contracts) is always full. Anything the tool is not sure
//      about takes the fuller level.
//   2. Each level says exactly what runs: which reviewers, which tests, which proofs. Small: one reviewer and the tests of
//      the touched files. Medium: two independent reviewers and the affected tests. Full: today's path.
//   3. The verdict line and the report say which level ran and why.
//   4. Run only the tests the diff can affect, by the plain certain case (same file or a direct importer); when unsure,
//      run more. Tests that the PR's own CI already ran green on the same commit are not run again; the report names the
//      CI run it relied on.
// The owner's design rule: accept only the plain certain case; everything else is "not sure" and takes the fuller path.
// No code here reads free wording.
// 2026-12-16 (Codex review PR 114, family 43): the risk is not guessed from path words alone (a DbContext and client
// types are on no list): a risky name only raises the level (RISKY_NAMES; whole words since 2026-12-22, owner, 1.6.5).
// The risk is size-check.mjs's own answer for the range: it reads the changed code, as a task's diff is sized.
// Small or medium only when git's own --raw and --numstat list every changed file as a plain text file (a plain name;
// added, changed or deleted; a regular file whose mode did not change; lines git counts; no NUL byte in either side), size-check read the same files, and it sized them
// tiny or small. A rename, a mode or type change, a gitlink, a symlink, a binary file, a name
// git would quote, or a read that failed: full.
//
// Lines: every line git counts as added or removed in every changed file but prose (README, *.md), blank and comment
// lines too: more lines only ever give a fuller level. Files: every changed file.
//
//   node review-level.mjs level --repo <worktree> --from <OLD> --at <NEW> [--json]
//   node review-level.mjs plan  --repo <worktree> --from <OLD> --at <NEW> [--notes <dir>] [--gh <owner/repo>]
//        prints the LEVEL:, REVIEWERS:, TESTS:, PROOFS: and PLACE: lines, and saves <notes>/review-plan.json
//        (a RECORD: line follows when the review record is not opened, with why)
// Exit 0: done. 1: plan: the stage record stayed busy; nothing was written. 2: a wrong call.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { sizeTask, fileKind, SIGNALS } from './size-check.mjs';
import { TEST_FILE } from './check-ticket-lines.mjs';
import { isMain } from './is-main.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `review-level.mjs — the level of a PR review, picked from the diff by fixed rules, and what each level runs.
Usage: node review-level.mjs level --repo <worktree> --from <OLD> --at <NEW> [--json]
       node review-level.mjs plan  --repo <worktree> --from <OLD> --at <NEW> [--notes <dir>] [--gh <owner/repo>]
            prints the level, reviewers, tests, proofs and place, and saves <notes>/review-plan.json
Exit 0: done. 1: plan: the stage record stayed busy; nothing was written. 2: a wrong call.
Example: node {script} plan --repo /work/review/pr-77 --from 1a2b3c4 --at 5d6e7f8 --notes /work/notes/pr-77`);

export const LEVELS = Object.freeze(['small', 'medium', 'full']);
export const LIMITS = Object.freeze({ small: { lines: 100, files: 8 }, medium: { lines: 400, files: 30 } });
export const PLAN_FILE = 'review-plan.json';
// pr-findings.mjs STAGES_FILE (a test keeps the two one). Round 4: importing it from review-reply.mjs, which imports this
// file, left `plan --notes` waiting on itself (exit 13, unsettled top-level await).
const STAGES_FILE = 'review-stages.json';

// What each level runs (item 2). A checking session for each P0 and P1 finding and a failing proof test for each real
// one are part of every level (full-pr-review.md, After the reports): a level removes reviewers and test runs that cannot
// find anything on a small change, never the check of a finding.
export const PLANS = Object.freeze({
  small: {
    reviewers: 1,
    reviewersText: 'one independent reviewer (this engine, the brief of full-pr-review.md)',
    tests: 'touched',
    testsText: 'the changed test files and every test file that names a changed file; the whole suite unless every changed file has a test the PR changes',
    proofsText: 'a separate checking session for each P0 and P1 finding, and a failing proof test for each real one',
  },
  medium: {
    reviewers: 2,
    reviewersText: 'two independent reviewers (both engines; with one engine signed in, two separate sessions of it)',
    tests: 'affected',
    testsText: 'the changed test files and every test file that names a changed file; the whole suite unless every changed file has a test the PR changes',
    proofsText: 'a separate checking session for each P0 and P1 finding, and a failing proof test for each real one',
  },
  full: {
    reviewers: 2,
    reviewersText: 'today\'s full review: both engines, every step of full-pr-review.md',
    tests: 'full',
    testsText: 'today\'s rules: the tests of full-pr-review.md, Tests the main session runs',
    proofsText: 'today\'s rules: a separate checking session for each P0 and P1 finding, a failing proof test for each real one',
  },
});

const slash = (p) => String(p || '').replace(/\\/g, '/');
const firstLine = (e) => String((e && e.message) || e).split('\n')[0];

// 2026-12-22 (owner, 1.6.5): "The review bot's level is inflated by parts of words. ... Change: match whole words of the
// path, split at separators and capitals, and also join neighbouring words so SignIn, signin and sign-in all still match."
// This replaces the 2026-12-16 rule (family 43), where each entry was a plain substring of the whole path: "api" in
// capitals, "auth" in AuthorCard and "sso" in ClassOption made a one-line change full. A name can still only raise the
// level. An entry counts when:
//   - one word of a folder or file name holds it (PaymentController, OAuth2, webhooks, passwordless), or
//   - neighbouring words of one folder or file name joined are it (Sign-In, App_Settings, 2FA).
// A joined name with no capitals (authservice.cs, usersession.cs) cannot be split, so a word that holds an entry counts
// unless it is a plain word of HARMLESS_WORDS: a word that is not there is not sure, so full. An entry with a dot is read
// in the whole path, as before. "api", "hook", "session" and "token" alone also have a place rule (COUNTS_HERE).
export const RISKY_NAMES = Object.freeze({
  auth: ['auth', 'login', 'logout', 'signin', 'signup', 'oidc', 'openid', 'saml', 'jwt', 'passw', 'password', 'identity', 'session', 'credential', 'token', 'sso', 'mfa', 'otp', '2fa'],
  payments: ['pay', 'billing', 'invoice', 'invoicing', 'checkout', 'refund', 'wallet', 'stripe', 'pric', 'subscription', 'ledger', 'currency', 'money', 'charge'],
  permissions: ['permission', 'polic', 'rbac', 'tenant', 'privilege', 'acl', 'role', 'claim', 'access', 'guard', 'grant', 'hook', 'webhook'],
  secrets: ['secret', 'vault', 'key', 'cert', 'env', 'pem', 'pfx', 'p12', 'jks', 'crt', 'appsettings', 'web.config'],
  migrations: ['migrat', 'flyway', 'liquibase', 'alembic', '.sql', 'schema', 'modelsnapshot'],
  'public API contracts': ['contract', 'openapi', 'swagger', 'graphql', 'gql', 'controller', 'endpoint', 'api', 'dto', 'proto'],
  'file handling': ['upload'],
});

const wordSet = (text) => new Set(text.trim().split(/\s+/));
// Plain words that only happen to hold an entry's letters (a final "s" is allowed). Only a word that can mean nothing
// risky belongs here: authority, environment, accessor, protocol and tokenization do not.
const HARMLESS_WORDS = wordSet(`
  author authored authoring authorship coauthor
  capital capitalize capitalized capitalization capitalise capitalised capitalisation rapid rapidly therapist therapies
  shaping reshaping scraping escaping landscaping
  lesson processor preprocessor microprocessor professor assessor compressor successor predecessor
  associate associated association associative assorted assortment blossom lasso espresso crossover
  designing assigning reassigning obsession possession tokenizer footprint footpath
  payload striped apricot concurrency
  police miracle obstacle spectacle tentacle pinnacle dataclass dataclasses
  disclaimer accessible accessibility accessory accessories guardian guardianship immigrant migrant fragrant
  secretary secretaries secretariat keyboard keyword keyframe keydown keyup keypress keystroke keynote keypad monkey turkey hockey
  certain certainly certainty uncertain uncertainty concert envelope
  contractor contraction prototype prototyping immigration emigration`);
// Folders right under the top of a repository of many projects: apps/api is a project's name.
const PROJECT_PARENTS = wordSet('apps packages projects');
// Files that answer or describe a call: with one of these words, "api" counts in a project's folder name too.
const ROUTE_WORDS = wordSet('route routes router routers routing urls handler handlers middleware middlewares hub hubs request requests response responses resolver resolvers rpc grpc');
const SERVER_WORDS = wordSet('server servers backend api apis service services database db functions lambda worker workers action actions loader security account accounts');
// Page code by its place, when its extension (.ts, .js) does not say so.
const PAGE_FOLDERS = wordSet('features components pages ui client frontend webapp views widgets screens layouts theme themes');
// Who runs a hook file that is no React hook.
const HOOK_HOSTS = wordSet('git husky claude codex cursor gemini copilot agent agents plugin plugins commit push server backend');
// Beside one of these words, "session" and "token" are about signing in, not a class or a design value.
const SIGN_IN_WORDS = wordSet(`user users guest admin account device access refresh bearer csrf xsrf id ids cookie cookies provider context
  manager store storage expiry expired expires expiration timeout idle renew renewal revoke revoked rotate rotation reset verify verified
  verification validate validator validation validity sign signed signer signing security secure client active current interceptor header headers
  invite invitation magic push cache redis http config options settings issue issuer generate generator decode decoder encode encoder
  parse parser hash encrypt decrypt`);
// They count in any other folder or file name of the path too (2026-12-22, second read of 1.6.5: csrf/TokenInput.tsx was a
// small review), but for the plain page words of PLAIN_PLACES (third read: token/ExpiryWarning.tsx was one too, since only
// some of them were listed as counting there; a word that is not surely plain counts now).
const PLAIN_PLACES = wordSet(`user users admin id ids provider context manager store storage cache config options settings client active current
  header headers`);
const SIGN_IN_PLACES = new Set([...SIGN_IN_WORDS].filter((w) => !PLAIN_PLACES.has(w)));
const NAME_FILLERS = wordSet('use get set is has new my app test tests spec index util utils helper helpers type types');

const VIEW_FILE = /\.(?:[jt]sx|vue|svelte|css|scss|less)$/i;
const SCRIPT_FILE = /\.[cm]?[jt]sx?$/i;

/**
 * A path as its folder and file names: [{ text, words, runs, capitals }]. `words` split at separators, capitals and
 * digits (JWTToken → jwt, token). `runs` take a row of capitals as one word, and `capitals` are those rows alone:
 * JWTconfig splits as "jw", "tconfig" in `words`.
 */
function namesOf(file) {
  const split = (text, re) => (text.match(re) || []).map((w) => w.toLowerCase());
  return slash(file).split('/').filter(Boolean).map((text) => ({
    text,
    words: split(text, /[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/g),
    runs: split(text, /[A-Z]{2,}|[A-Z]?[a-z]+|\d+/g),
    capitals: split(text, /[A-Z]{2,}/g),
  }));
}

/** True when `words` holds two to four neighbours that joined are `entry` or its plural. */
const joins = (words, entry) => words.some((_, i) => [2, 3, 4].some((n) => i + n <= words.length && [entry, `${entry}s`].includes(words.slice(i, i + n).join(''))));

const anyWord = (names, set) => names.some((n) => n.words.some((w) => set.has(w)));

/** Page code, surely: a view or a style file, or a script in a page folder, with no server word in its path. */
function isPageCode(names) {
  const file = names.at(-1).text;
  if (anyWord(names, SERVER_WORDS) || anyWord(names, ROUTE_WORDS)) return false;
  return VIEW_FILE.test(file) || (SCRIPT_FILE.test(file) && anyWord(names.slice(0, -1), PAGE_FOLDERS));
}

/** "api" in the name at `i` counts, but for a project's own folder (Acme.Api, shop-api at the top, apps/api) over a file
 *  that names no route and may hold no contract (.yaml, .json). Controllers, endpoints and contracts are entries of
 *  their own. */
function apiCounts(names, i) {
  const { text, words } = names[i];
  const inParent = i === 1 && PROJECT_PARENTS.has(names[0].text.toLowerCase());
  const project = i < names.length - 1 && (/^[A-Z]\w*(?:\.[A-Z]\w*)+$/.test(text) || (words.at(-1) === 'api' && (inParent || (i === 0 && words.length > 1))));
  return !project || anyWord(names, ROUTE_WORDS) || /\.(?:ya?ml|json)$/i.test(names.at(-1).text);
}

/** "hook" in the name at `i` counts, but for a React hook: a use*.ts file, or a file of page code in a hooks folder.
 *  A hidden folder (.claude, .husky) or a host's name in the path is no React folder. */
function hookCounts(names, i) {
  const file = names.at(-1);
  if (names.some((n) => n.text.startsWith('.')) || anyWord(names, HOOK_HOSTS) || !SCRIPT_FILE.test(file.text)) return true;
  if (file.words[0] === 'use' && file.words.length > 2) return false;
  return i === names.length - 1 || !isPageCode(names);
}

/** "session" or "token" in the name at `i` counts, but in page code with no sign-in word beside it, in that name or in
 *  another part of the path (SIGN_IN_PLACES). A file named only that (session.ts, useSession.ts) is not sure, so it counts. */
function signInCounts(names, i) {
  if (!isPageCode(names) || names[i].words.some((w) => SIGN_IN_WORDS.has(w)) || anyWord(names, SIGN_IN_PLACES)) return true;
  return i === names.length - 1 && names[i].words.slice(0, -1).every((w) => NAME_FILLERS.has(w) || /^(?:session|token)s?$/.test(w));
}

const COUNTS_HERE = { api: apiCounts, hook: hookCounts, session: signInCounts, token: signInCounts };

/** True when a path holds a RISKY_NAMES entry as the rule above RISKY_NAMES reads it. `names`: namesOf(file). */
function holdsEntry(file, names, entry) {
  if (entry.includes('.')) return file.toLowerCase().includes(entry);
  // The one entry that starts with a digit: 2fapage cannot be split, Step2Factory can.
  if (entry === '2fa' && /2(?:fa|FA|Fa(?![a-z]))/.test(file)) return true;
  const harmless = (w) => HARMLESS_WORDS.has(w) || HARMLESS_WORDS.has(w.replace(/s$/, ''));
  return names.some((n, i) => {
    // A row of capitals may end in the next word's first letter (CSSOptions): there a short entry must be all of it.
    const held = [...n.words.filter((w) => w.includes(entry)), ...n.capitals.filter((w) => w === entry || (entry.length > 3 && w.includes(entry)))].filter((w) => !harmless(w));
    const alone = (w) => w === entry || w === `${entry}s`;
    if (held.some((w) => !alone(w))) return true;
    if (!held.length && !joins(n.words, entry) && !joins(n.runs, entry)) return false;
    return !COUNTS_HERE[entry] || COUNTS_HERE[entry](names, i);
  });
}

/**
 * The level of a change. `files`: [{ name, lines }] as git lists them (gitList); `size`: size-check.mjs's answer for the
 * same range; `unsure`: why the change was not read whole. Returns { level, lines, files, risks: [], unsure: [], why,
 * plainWhy, changed, gone }: `changed` (every changed name) and `gone` (the deleted ones) only when read whole, else null.
 */
export function pickLevel({ files = [], size = null, unsure = [] } = {}) {
  const count = files.length;
  const lines = files.filter((f) => fileKind(f.name) !== 'doc').reduce((n, f) => n + (f.lines || 0), 0);
  const notSure = [...unsure];
  if (!notSure.length && !size) notSure.push('size-check did not size the change');
  // A risk: a signal that raises size-check's size past small (its own rule, decide()); its label names it.
  const risks = size ? Object.entries(size.signals || {}).filter(([k]) => SIGNALS[k] && !['tiny', 'small'].includes(SIGNALS[k].size)).map(([k, where]) => ({ risk: SIGNALS[k].label, files: where })) : [];
  if (size && !['tiny', 'small'].includes(size.size) && !risks.length) risks.push({ risk: `size ${size.size}`, files: [] });
  const named = files.map((f) => ({ file: slash(f.name), names: namesOf(f.name) }));
  for (const [area, entries] of Object.entries(RISKY_NAMES)) {
    const hit = named.filter(({ file, names }) => entries.some((e) => holdsEntry(file, names, e))).map(({ file }) => file);
    if (hit.length) risks.push({ risk: area, files: hit });
  }
  const counted = `${lines} line${lines === 1 ? '' : 's'} changed in ${count} file${count === 1 ? '' : 's'}`;
  const whole = !notSure.length;
  const result = (level, why, plainWhy) => ({ level, lines, files: count, risks, unsure: notSure, why, plainWhy, changed: whole ? files.map((f) => f.name) : null, gone: whole ? files.filter((f) => f.gone).map((f) => f.name) : null });
  if (notSure.length) return result('full', `${counted}; not sure: ${notSure.join('; ')}`, `${counted}, not sure of every file`);
  if (risks.length) {
    return result('full', `${counted}; touches a risky area: ${risks.map((r) => `${r.risk}${r.files.length ? ` (${r.files.join(', ')})` : ''}`).join('; ')}`, `${counted}, touches ${risks.map((r) => r.risk).join(', ')}`);
  }
  if (!count) return result('full', 'no changed file was found; not sure', 'no changed file was found');
  const s = LIMITS.small, m = LIMITS.medium;
  if (lines <= s.lines && count <= s.files) return result('small', `${counted} (small: at most ${s.lines} and ${s.files}), no risky area`, `${counted}, no risky area`);
  if (lines <= m.lines && count <= m.files) return result('medium', `${counted} (medium: at most ${m.lines} and ${m.files}), no risky area`, `${counted}, no risky area`);
  return result('full', `${counted} (more than medium: ${m.lines} and ${m.files})`, `${counted}, larger than medium`);
}

// A name git writes as it is (no quoting): printable ASCII, no quote or backslash, no space at either end.
const PLAIN_NAME = /^(?!.*["\\])[!-~](?:[ -~]*[!-~])?$/;
const REGULAR = /^(?:100644|100755|000000)$/;
const KIND_OF = { R: 'renamed', C: 'copied', T: 'changed in type', U: 'unmerged', X: 'unknown' };

/**
 * True when a blob may be binary: a NUL byte anywhere in it, or a blob that cannot be read. 2026-12-16 (Codex check
 * f114level, family 43): git's own test reads only the first 8000 bytes, so a NUL byte after them was missed.
 */
function anyNul(repo, blobs) {
  try { return catBatch(repo, blobs).some((b) => !b || b.includes(0)); } catch { return true; }
}

/** The blobs `specs` name (ids or <commit>:<path>), read by one git cat-file --batch: a Buffer each, null when it is no
 *  blob. Round 4: one git process for many files, never one per file. Throws when git fails. */
function catBatch(repo, specs) {
  if (!specs.length) return [];
  const r = spawnSync('git', ['cat-file', '--batch'], { cwd: repo, input: specs.join('\n') + '\n', windowsHide: true, maxBuffer: 1024 * 1024 * 1024 });
  if (r.status !== 0 || !r.stdout) throw new Error('git cat-file --batch failed');
  const out = [];
  for (let n = 0, at = 0; n < specs.length; n++) {
    const end = r.stdout.indexOf(10, at);
    if (end < 0) throw new Error('git cat-file --batch gave a short answer');
    const head = r.stdout.subarray(at, end).toString();
    const [, type, bytes] = / (\w+) (\d+)$/.exec(head) || [];
    if (/ missing$/.test(head) || !type) { out.push(null); at = end + 1; continue; }
    const body = r.stdout.subarray(end + 1, end + 1 + Number(bytes));
    if (body.length !== Number(bytes)) throw new Error('git cat-file --batch gave a short answer');
    out.push(type === 'blob' ? body : null);
    at = end + 1 + body.length + 1;
  }
  return out;
}

/** git's own list of OLD..NEW (family 43): { files: [{ name, lines, gone }], unsure: [] }; unsure holds the first doubt. */
export function gitList(repo, from, at) {
  const run = (form) => execFileSync('git', ['diff', form, '-z', '--no-abbrev', '--find-renames', '--no-relative', '--no-textconv', '--no-ext-diff', '--ignore-submodules=none', '--no-color', from, at, '--'], { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  const no = (why) => ({ files: [], unsure: [why] });
  const raw = run('--raw').split('\0');
  const files = [], blobs = [];
  for (let i = 0; i < raw.length - 1; i += 2) {
    const [m1, m2, b1, b2, st] = raw[i].replace(/^:/, '').split(' ');
    const name = raw[i + 1];
    if (!raw[i].startsWith(':') || !st) return no('git\'s list of changed files could not be read');
    if (!/^[AMD]$/.test(st)) return no(`git lists ${name} as ${KIND_OF[st[0]] || st} (only an added, changed or deleted file is plain)`);
    if (!PLAIN_NAME.test(name)) return no(`a changed file name git would quote (${JSON.stringify(name)})`);
    if (!REGULAR.test(m1) || !REGULAR.test(m2) || (st === 'M' && m1 !== m2)) return no(`${name}: mode ${m1} → ${m2} (only a regular file with an unchanged mode is plain)`);
    files.push({ name, lines: null, gone: st === 'D' });
    for (const b of [b1, b2]) if (!/^0+$/.test(b)) blobs.push(b);
  }
  const counted = new Map();
  for (const tok of run('--numstat').split('\0').filter(Boolean)) {
    const m = /^(\d+|-)\t(\d+|-)\t([^]+)$/.exec(tok);
    if (!m || m[1] === '-' || m[2] === '-') return no(`git cannot count the lines of ${m ? m[3] : 'a changed file'} (a binary file)`);
    counted.set(m[3], Number(m[1]) + Number(m[2]));
  }
  for (const f of files) { if (!counted.has(f.name)) return no(`git did not count the lines of ${f.name}`); f.lines = counted.get(f.name); }
  if (counted.size !== files.length) return no('git counted other files than it listed');
  if (anyNul(repo, blobs)) return no('a changed file has a NUL byte (a binary file git was told to read as text)');
  return { files, unsure: [] };
}

/**
 * A file git's index marks so that git stops comparing it with the work folder: skip-worktree (a sparse checkout leaves
 * the file out) or assume-unchanged. Then neither git diff nor size-check's read of the work folder sees that file as it
 * is at NEW. Returns the first such name, or ''. Throws when git fails.
 */
function hiddenFromGit(repo) {
  for (const entry of gitOut(repo, ['ls-files', '-v', '-z']).split('\0')) {
    if (entry && (entry[0] === 'S' || /^[a-z]$/.test(entry[0]))) return entry.slice(2);
  }
  return '';
}

/** The repository's top folder, or `repo` when git cannot say. Round 4: from a subfolder, git ls-files and git grep list
 *  only that subfolder (a hidden file elsewhere went unseen, so a hidden [AllowAnonymous] change came out small). */
const topOf = (repo) => { try { return path.resolve(gitOut(repo, ['rev-parse', '--show-toplevel']).trim()); } catch { return repo; } };

/** The level of the diff OLD..NEW in a repository. Never throws: a change not read whole is full, with why. */
export function levelOf(dir, from, at) {
  const repo = topOf(dir);
  let list, size;
  try { list = gitList(repo, from, at); } catch (e) { return pickLevel({ unsure: [`the diff could not be read (${firstLine(e)})`] }); }
  if (list.unsure.length) return pickLevel(list);
  // 2026-12-16 (Codex check f114level, family 43): size-check reads the changed files and searches their callers in the
  // work folder. Sure only when that folder is NEW for every tracked file: no file git stops comparing (a sparse
  // checkout left an added Orders.cs out), and size-check's own answer that nothing differs (a deleted callers file).
  let hidden;
  try { hidden = hiddenFromGit(repo); } catch (e) { return pickLevel({ files: list.files, unsure: [`the work folder's files could not be listed (${firstLine(e)})`] }); }
  if (hidden) return pickLevel({ files: list.files, unsure: [`${hidden} is not compared with the work folder (a sparse checkout, skip-worktree or assume-unchanged), so the work folder is not read as NEW`] });
  try { size = sizeTask({ repo, range: { from, at } }); } catch (e) { return pickLevel({ files: list.files, unsure: [`size-check could not size the change (${firstLine(e)})`] }); }
  if (!size.range || size.range.workFolder !== true) return pickLevel({ files: list.files, unsure: ['the work folder is not NEW for every tracked file, so size-check counted the callers of other code'] });
  // size-check read the same files git counted: no other file, no rename, no binary file.
  const read = list.files.filter((f) => f.lines > 0).length;
  if (size.files !== read || (size.renamed || []).length || (size.binary || []).length) return pickLevel({ files: list.files, unsure: [`size-check read ${size.files} changed file(s) where git counted ${read}`] });
  return pickLevel({ files: list.files, size });
}

/** The verdict line's level part: "small review: 40 lines of real code in 3 files, no risky area" (no file name). */
export const levelPhrase = (l) => `${l.level} review: ${l.plainWhy}`;

// ---- item 4: which tests run ----

const JS = /\.[cm]?[jt]sx?$/i;
const PY = /\.py$/i;

/** A file's name without its folder, extension and test marks: Foo.test.ts, FooTests.cs, test_foo.py → foo. */
export function stemOf(file) {
  let b = path.posix.basename(slash(file)).replace(/\.[^.]+$/, '');
  b = b.replace(/[._-](?:test|tests|spec|specs)$/i, '').replace(/(?:Tests?|Specs?)$/, '').replace(/^test_/i, '');
  return b.toLowerCase();
}

const gitOut = (repo, args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });

// 2026-12-16 (Codex check f114level, family 44): test code by its place or name, wider than TEST_FILE (a Jest
// __tests__ folder, spec/ and e2e/ folders, -test and .spec names): such a file that names a changed file runs.
// Round 4: Node's own default names test-*.js and test.js too.
const TEST_LIKE = /(?:^|\/)(?:__tests?__|tests?|specs?|e2e)\/|[._-](?:tests?|specs?)\.[^/]+$|(?:^|\/)test_[^/]+$|(?:^|\/)test(?:-[^/]*)?\.[cm]?[jt]sx?$|_test\.[^/]+$/i;
/** True for a file that may be test code: TEST_FILE, or a test place or name (TEST_LIKE). */
export const isTestLike = (f) => TEST_FILE.test(slash(f)) || TEST_LIKE.test(slash(f));
// A file a test runner runs by its own name or place: *.test.js, *.spec.ts, test-*.js, test.js, a file in __tests__,
// test_*.py, *_test.py. Only such a changed file counts as the test of a changed file; a helper next to the tests does not.
const RUNNABLE = /(?:[._-](?:test|spec)s?\.[cm]?[jt]sx?$|(?:^|\/)test(?:-[^/]*)?\.[cm]?[jt]sx?$|(?:^|\/)__tests__\/.+\.[cm]?[jt]sx?$|(?:^|\/)test_[^/]*\.py$|_test\.py$)/i;

/** The files at commit `at` that `git grep <args>` finds in `paths` (all files when none). Throws when git fails. */
function grepAt(repo, at, args, paths = []) {
  const r = spawnSync('git', ['grep', '-l', '-z', ...args, at, '--', ...paths], { cwd: repo, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (r.status === 1 && !r.stderr) return [];
  if (r.status !== 0) throw new Error(`git grep failed (${String(r.stderr || r.error || '').split('\n')[0]})`);
  return r.stdout.split('\0').filter(Boolean).map((l) => l.slice(at.length + 1));
}
/** The test files at commit `at` that name `word` as a word, any case (git grep reads every file). Throws when git fails. */
export const testsNaming = (repo, at, word) => grepAt(repo, at, ['-i', '-w', '-F', '-e', word]).filter(isTestLike);
// Round 4: the files read for imports are only those with an import line naming the word as a module: a relative
// JavaScript path that ends in it (`'./cart'`, `'../src/cart.js'`; `'node:test'` is none), or a Python from/import line.
const ere = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const importLine = (w) => `['"]\\.{1,2}/([^'"]*/)?${ere(w)}(\\.[a-z]+)?['"]|^[[:space:]]*(from|import)([[:space:]]|[[:space:]].*[^A-Za-z0-9_])${ere(w)}([^A-Za-z0-9_]|$)`;

// The settings that let an import name another file than the one it reaches (tsconfig or jsconfig paths, a bundler or
// Jest alias, Babel's module-resolver, package.json imports and exports). With one at NEW, a word search can miss a test
// that imports a changed file by another name (`@basket` for src/cart.ts): not sure. Round 4: a tsconfig, jsconfig or
// Babel file that `extends` another inherits its paths or aliases from a file of any name: not sure too.
const ALIAS_WORDS = 'alias|moduleNameMapper|module-resolver|moduleDirectories|modulePaths|"paths"|"imports"|"exports"';
const ALIAS_FILES = [':(glob)**/tsconfig*.json', ':(glob)**/jsconfig*.json', ':(glob)**/package.json', ':(glob)**/*.config.*', ':(glob)**/.babelrc*', ':(glob)**/.swcrc'];
const EXTENDS_FILES = [':(glob)**/tsconfig*.json', ':(glob)**/jsconfig*.json', ':(glob)**/.babelrc*', ':(glob)**/babel.config.*'];
/** The settings files at commit `at` that may rename an import: [{ file, scoped }]; `scoped` when it only `extends`
 *  (it sets the imports of its own folder: it counts only there). Throws when git fails. */
export function aliasSettings(repo, at) {
  const renames = new Set(grepAt(repo, at, ['-I', '-i', '-E', '-e', ALIAS_WORDS], ALIAS_FILES));
  const inherits = grepAt(repo, at, ['-I', '-F', '-e', '"extends"'], EXTENDS_FILES).filter((f) => !renames.has(f));
  return [...[...renames].map((file) => ({ file, scoped: false })), ...inherits.map((file) => ({ file, scoped: true }))].sort((a, b) => (a.file < b.file ? -1 : 1));
}

const noExt = (p) => p.replace(/\.(?:d\.ts|[cm]?[jt]sx?|py)$/i, '');
const nameWithoutExt = (f) => path.posix.basename(slash(f)).replace(/\.[^.]+$/, '');
// Round 4: comments and strings go before import lines are read, so an import written inside a string or a docstring
// counts for nothing. A JavaScript string stays only as its number, to read an import's own module path back. A regex
// literal (a / where a value starts) goes too, so a quote inside it starts no string.
const JS_SKIP = /\/\*[\s\S]*?\*\/|\/\/[^\n]*|`(?:\\[\s\S]|[^\\`])*`|(?<=(?:^|[\n(,=:[!&|?{};])[ \t]*)\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[a-z]*|(['"])(?:\\.|(?!\1)[^\\\n])*\1/g;
const PY_SKIP = /"""[\s\S]*?"""|'''[\s\S]*?'''|#[^\n]*|(['"])(?:\\.|(?!\1)[^\\\n])*\1/g;
// A string in an import, a re-export, a dynamic import, a require or a test runner's mock.
const JS_SPEC = /(?:\bfrom|\bimport|\b(?:require|import|(?:jest|vi)\.(?:mock|doMock|requireActual|importActual))\s*\()\s*(['"])(\d+)\1/g;
/** The relative module paths a JavaScript or TypeScript text imports. */
function jsSpecs(text) {
  const kept = [];
  const code = String(text).replace(JS_SKIP, (m, q) => (q ? `${q}${kept.push(m.slice(1, -1)) - 1}${q}` : ' '));
  return [...code.matchAll(JS_SPEC)].map((m) => kept[Number(m[2])]).filter((s) => /^\.{1,2}\//.test(s));
}
// Round 4: an import that names an extension reaches that file only (TypeScript writes .js for the .ts file); without
// one, the one file of that path with a JavaScript or TypeScript extension: with two at NEW (cart.js and cart.mjs) it is
// not sure which, so it covers neither. `has`: the path is at NEW (null: not known).
const TS_OF = { '.js': ['.ts', '.tsx'], '.jsx': ['.tsx'], '.mjs': ['.mts'], '.cjs': ['.cts'] };
const JS_EXTS = ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx'];
function reaches(p, file, has) {
  const ext = (/\.[cm]?[jt]sx?$/i.exec(p) || [''])[0];
  if (!ext) return noExt(file) === p && !(has && JS_EXTS.some((e) => p + e !== file && has(p + e)));
  return file === p || (TS_OF[ext.toLowerCase()] || []).some((e) => file === p.slice(0, -ext.length) + e);
}

/**
 * The modules a Python test imports, as paths without .py: `from . import a` and `from .a import x` from its folder.
 * Round 4: an absolute import lives under one root, the first of the top folder and src/ that holds its first name
 * (`has`: a file or a folder with "/" at NEW; null: not known, the top folder). `from pkg import cart` with a pkg.py
 * imports a name of that file, never a module cart.
 */
function pyModules(test, text, has) {
  const known = (p) => (has ? has(p) : true);
  const dir = path.posix.dirname(test);
  const out = [];
  const root = (n) => ['', 'src/'].find((r) => known(`${r}${n.split('/')[0]}.py`) || known(`${r}${n.split('/')[0]}/`));
  const add = (p, absolute) => {
    const n = path.posix.normalize(p);
    const r = absolute ? root(n) : '';
    if (r !== undefined) out.push(r + n);
    return r === undefined ? '' : r + n;
  };
  const base = (dotted) => {
    const m = /^(\.*)([\w.]*)$/.exec(dotted);
    if (!m) return null;
    const rest = m[2] ? m[2].split('.').filter(Boolean).join('/') : '';
    if (!m[1]) return { at: rest, absolute: true };
    let from = dir;
    for (let i = 1; i < m[1].length; i++) from = path.posix.dirname(from);
    return { at: rest ? `${from}/${rest}` : from, absolute: false };
  };
  const t = String(text).replace(PY_SKIP, (m) => (m[0] === '#' ? '' : '""'));
  for (const m of t.matchAll(/^[ \t]*from[ \t]+(\.*[\w.]*)[ \t]+import[ \t]+(\([^)]*\)|[^\n;]+)/gm)) {
    const b = base(m[1]);
    if (!b) continue;
    const mod = b.at && m[1].replace(/\./g, '') ? add(b.at, b.absolute) : b.at;
    if (b.absolute && !mod) continue;
    if (has && has(`${mod}.py`)) continue;
    for (const part of m[2].replace(/[()]/g, '').split(',')) {
      const name = part.trim().split(/\s+as\s+/)[0].trim();
      if (/^\w+$/.test(name)) out.push(mod ? `${mod}/${name}` : name);
    }
  }
  for (const m of t.matchAll(/^[ \t]*import[ \t]+([^\n;]+)/gm)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/)[0].trim();
      if (/^[\w.]+$/.test(name)) add(name.split('.').join('/'), true);
    }
  }
  return out;
}

/** True when the text of test file `test` imports `file` itself (resolved by path, never by a word). `has(path)`: the file
 *  or a folder with "/" is in the repository at NEW (default null: not known). */
export function importsFile(test, text, file, has = null) {
  const want = slash(file);
  if (JS.test(test) && JS.test(want)) return jsSpecs(text).some((s) => reaches(path.posix.normalize(path.posix.join(path.posix.dirname(slash(test)), s)), want, has));
  if (PY.test(test) && PY.test(want)) return pyModules(slash(test), text, has).includes(noExt(want));
  return false;
}

/**
 * The tests a review runs here (item 4). `changed`: every changed name from the level's own read (null: not read whole);
 * `gone`: the deleted ones; `find(word)`: the test files at NEW that name the word (testsNaming); `read(file)`: a file's
 * text at NEW; `aliases()`: the settings at NEW that may rename an import (aliasSettings). `level`: small or medium
 * narrow; full keeps today's rules (the whole suite here, unless CI passed). `ci`: ciGreen's answer.
 * Returns { mode: 'ci'|'today'|'some'|'all'|'none', files: [], why: [], ci? }: 'ci' (small, medium) runs nothing CI ran
 * green on this commit; 'today' (full) is today's rule for a green CI.
 * 2026-12-16 (Codex review PR 114, family 44): narrow only when sure: every changed code file is JavaScript, TypeScript
 * or Python (their imports name the file), is no index or __init__ module, and is a test the PR changes or is imported by
 * one (coordinator: the owner's "every change has a test"); then the changed tests and every test file that names a
 * changed file run, small and medium alike. Else the whole suite.
 * 2026-12-16 (Codex check f114level, family 44): "imported by one" is read from the changed runnable test's own import
 * lines, resolved to the changed file's path (a word in a comment, a helper next to the tests and a test of a file of the
 * same name elsewhere covered a file before). The tests that run are still found by words: a test file by name or place
 * (a Jest __tests__ file too) that names the file's stem or whole name (`from tests.test_utils import make`). An import
 * setting that renames modules or a test that cannot be read: the whole suite.
 * Round 4 (2026-12-17): `list()`: every file at NEW; `find(word, true)`: every file with an import line that names the
 * word as a module (read for imports); `readMany(files)`: their texts in one read. With `list`, the narrowed run is the
 * union with 34264b7's own choice for the same change (oldChoice), and 34264b7's whole suite stays the whole suite: never
 * fewer tests than 34264b7. A test runs when its import lines reach the changed file, directly or through files that
 * import it (any file for a changed test or helper; test files for code); a word in a comment covers nothing. A changed
 * helper that no runnable test reaches that way (a conftest, a setup file) and a deleted file that other code still
 * imports: the whole suite. C#, Go and other languages whose imports are not read narrow at small only, when the PR
 * changes the file's own test: its name plus the language's test suffix, same extension, in the file's own folder or its
 * test project's (Run.cs → Tool.Tests/RunTests.cs, cart.go → cart_test.go); Go runs every test of the package. A
 * tsconfig, jsconfig or Babel file that only `extends` counts only when its folder holds a changed file or a chosen test.
 */
const TEST_SUFFIXES = ['Tests', 'Test', '_test', '_spec', 'Spec'];
// A test folder for a source folder: the same, or with a folder S as S.Tests, S.Test or STests, and src as test or tests.
const TEST_DIR = (s, t) => s === t || t === `${s}.Tests` || t === `${s}.Test` || t === `${s}Tests` || (s === 'src' && /^tests?$/.test(t));
const ownFolder = (d, t) => d.split('/').length === t.split('/').length && d.split('/').every((s, i) => TEST_DIR(s, t.split('/')[i]));
export function selectTests({ changed = null, gone = [], find = () => { throw new Error('no search'); }, read = () => { throw new Error('no reader'); }, readMany = null, aliases = () => { throw new Error('no search'); }, list = null, level = 'full', ci = null } = {}) {
  // A full review keeps today's rules (full-pr-review.md, Tests the main session runs, item 2): with CI green on this
  // commit the full suite is not run again, and the changed files' tests, the CI-skipped tests that cover the change and
  // the proof tests still run.
  // f114level: only ciGreen's own answer counts; an object that only says green is no record of GitHub.
  const green = Boolean(ci && ciAnswers.has(ci) && ci.green);
  if (green && level === 'full') return { mode: 'today', files: [], why: [`CI passed on this commit: ${ci.line}`], ci };
  if (green) return { mode: 'ci', files: [], why: [`CI passed on this commit: ${ci.line}`], ci };
  const all = (why) => ({ mode: 'all', files: [], why: [`${why}; the whole suite runs`] });
  if (level === 'full') return all('full level: today\'s rules, CI did not pass on this commit');
  if (!Array.isArray(changed) || !changed.length) return all('the changed files are not known; not sure');
  const code = changed.map(slash).filter((f) => fileKind(f) !== 'doc');
  if (!code.length) return { mode: 'none', files: [], why: ['no code file changed; no test reaches the change'] };
  const lost = new Set(gone.map(slash));
  const runs = (f) => isTestLike(f) && RUNNABLE.test(f);
  let settings = [];
  if (code.some((f) => JS.test(f))) {
    try { settings = aliases().map((s) => (typeof s === 'string' ? { file: s, scoped: false } : s)); } catch (e) { return all(`the import settings could not be searched (${firstLine(e)}); not sure`); }
    const renames = settings.find((s) => !s.scoped);
    if (renames) return all(`${renames.file} may make an import name another file (an alias, paths, imports or exports setting); not sure which tests reach the changed JavaScript or TypeScript`);
  }
  let atNew;
  try { atNew = list ? new Set(list().map(slash)) : null; } catch (e) { return all(`the files at NEW could not be listed (${firstLine(e)}); not sure`); }
  const dirs = new Set([...(atNew || []), ...lost].flatMap((p) => p.split('/').slice(0, -1).map((_, i, a) => `${a.slice(0, i + 1).join('/')}/`)));
  const has = atNew ? (p) => atNew.has(p) || lost.has(p) || dirs.has(p) : null;
  const getMany = readMany || ((files) => new Map(files.map((f) => [f, read(f)])));
  const picked = new Set(), named = new Map(), texts = new Map();
  const words = (x) => [...new Set([stemOf(x), nameWithoutExt(x).toLowerCase()])];
  const namers = (x) => words(x).flatMap((w) => find(w)).map(slash);
  const importers = (x) => { if (!named.has(x)) named.set(x, [...new Set(words(x).flatMap((w) => find(w, true)).map(slash))]); return named.get(x); };
  // The runnable tests whose import lines reach `f`, through any file for a test or helper, through test files for code.
  const reach = (f) => {
    const deep = isTestLike(f), tests = [], seen = new Set([f]), asked = new Set();
    for (let wave = [f]; wave.length;) {
      const pairs = wave.flatMap((x) => importers(x).filter((t) => !seen.has(t) && !asked.has(`${x}\0${t}`)).map((t) => [x, t]));
      pairs.forEach(([x, t]) => asked.add(`${x}\0${t}`));
      for (const [t, text] of getMany([...new Set(pairs.map(([, t]) => t))].filter((t) => !texts.has(t)))) texts.set(t, text);
      wave = [];
      for (const [x, t] of pairs) {
        if (seen.has(t) || !importsFile(t, texts.get(t), x, has)) continue;
        seen.add(t);
        if (runs(t)) tests.push(t);
        if (deep || isTestLike(t)) wave.push(t);
      }
    }
    return tests;
  };
  const sameStem = (f) => (atNew ? [...atNew].filter((t) => TEST_FILE.test(t) && stemOf(t) === stemOf(f)) : []);
  for (const f of code) {
    const stem = stemOf(f), isLost = lost.has(f), base = nameWithoutExt(f), ext = path.posix.extname(f), dir = path.posix.dirname(f);
    if (!stem || stem === 'index' || stem === '__init__') return all(`not sure which tests reach ${f} (an index or __init__ module is imported by its folder's name)`);
    let hits, users;
    if (!JS.test(f) && !PY.test(f)) {
      const isTest = isTestLike(f) && TEST_SUFFIXES.some((s) => base.endsWith(s));
      const own = code.filter((t) => !lost.has(t) && isTestLike(t) && path.posix.extname(t) === ext && TEST_SUFFIXES.some((s) => nameWithoutExt(t) === base + s) && ownFolder(dir, path.posix.dirname(t)));
      const twin = code.some((g) => g !== f && path.posix.basename(g) === path.posix.basename(f));
      if (level !== 'small' || isLost || twin || (!isTest && !own.length)) return all(`not sure which tests reach ${f} (its imports are not read here: only a small change whose own test the PR changes, such as ${base}Tests${ext} or ${base}_test${ext} in its folder, narrows)`);
      try { hits = namers(f).filter((t) => path.posix.extname(t) === ext); } catch (e) { return all(`the test files could not be searched (${firstLine(e)}); not sure`); }
      // A Go package is one unit: its tests use the changed file's names without naming the file.
      users = [...(isTest ? [f] : own), ...(ext === '.go' && atNew ? [...atNew].filter((t) => path.posix.dirname(t) === dir && t.endsWith('_test.go')) : [])];
    } else {
      try { hits = namers(f); users = reach(f); } catch (e) { return all(`the test files could not be searched or read (${firstLine(e)}); not sure`); }
      // Owner: "every change has a test": a changed runnable test, or a file a runnable test the PR changes imports.
      if (isTestLike(f) && !runs(f) && !users.length) return all(`no runnable test imports the changed test helper ${f} by an import line; not sure which tests use it`);
      if (!isTestLike(f) && !isLost && !users.some((t) => code.includes(t) && !lost.has(t))) return all(`no runnable test file the PR changes imports ${f}; not sure`);
      if (runs(f) && !isLost) users.push(f);
    }
    for (const t of [...hits.filter((t) => t !== f), ...users, ...sameStem(f)]) picked.add(t);
  }
  const inFolder = (s) => { const d = path.posix.dirname(s.file); return d === '.' || [...code, ...picked].some((f) => f.startsWith(`${d}/`)); };
  const inherits = settings.find(inFolder);
  if (inherits) return all(`${inherits.file} extends another settings file, which may make an import name another file; not sure which tests reach the changed JavaScript or TypeScript`);
  // Never fewer than 34264b7 chose for the same change.
  if (atNew) {
    let old;
    try { old = oldChoice({ code: changed.map(slash), atNew, level, getMany }); } catch (e) { return all(`the test files could not be read (${firstLine(e)}); not sure`); }
    if (!old) return all('34264b7 ran the whole suite for this change; never fewer here');
    old.forEach((t) => picked.add(t));
  }
  const files = [...picked].sort();
  if (!files.length) return all('no changed test file is left; not sure');
  return { mode: 'some', files, why: [] };
}

// 34264b7's choice (round 4): its relative-import reading and its rule, kept as it was (a test file it cannot read: the
// whole suite here, where 34264b7 skipped it), so a narrowed run is never smaller. `code`: the changed names; `atNew`:
// the files at NEW. Returns null for the whole suite, else its test files.
const OLD_EXTS = ['', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx', '/index.js', '/index.ts', '/index.mjs', '/index.tsx'];
function oldImports(file, text) {
  const dir = path.posix.dirname(file);
  const out = [];
  if (JS.test(file)) {
    for (const m of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const base = path.posix.normalize(path.posix.join(dir, m[1]));
      for (const e of OLD_EXTS) out.push(base + e);
      if (/\.js$/i.test(base)) out.push(base.replace(/\.js$/i, '.ts'), base.replace(/\.js$/i, '.tsx'));
    }
  } else if (PY.test(file)) {
    for (const m of text.matchAll(/^\s*(?:from\s+([\w.]+)\s+import|import\s+([\w.]+))/gm)) {
      const rel = (m[1] || m[2]).replace(/^\.+/, '').replace(/\./g, '/');
      if (rel) out.push(`${rel}.py`, `${rel}/__init__.py`, path.posix.join(dir, `${rel}.py`));
    }
  }
  return out;
}
function oldChoice({ code: changed, atNew, level, getMany }) {
  const tests = [...atNew].filter((f) => TEST_FILE.test(f));
  const picked = new Set();
  const code = changed.filter((f) => fileKind(f) !== 'doc' && fileKind(f) !== 'locale');
  for (const f of code) if (TEST_FILE.test(f) && atNew.has(f)) picked.add(f);
  let importers = level === 'medium';
  const sources = code.filter((f) => !TEST_FILE.test(f));
  for (const s of sources) {
    const named = tests.filter((t) => stemOf(t) === stemOf(s));
    named.forEach((t) => picked.add(t));
    if (!named.length) importers = true;
  }
  if (importers && sources.length) {
    if (sources.some((s) => !JS.test(s) && !PY.test(s))) return null;
    const rest = tests.filter((t) => !picked.has(t));
    const texts = getMany(rest);
    for (const t of rest) if (oldImports(t, texts.get(t) || '').some((p) => sources.includes(p))) picked.add(t);
  }
  return picked.size || !sources.length ? [...picked] : null;
}

/**
 * Did the PR's own CI pass on exactly this commit (item 4)? GitHub's own record of the commit: `checkSuites` (a workflow
 * run is one; it completes only when every job it makes has finished), `checkRuns` (the jobs) and `statuses` (status
 * contexts). Only the plain case passes: `head` is a full commit id; at least one suite and one run; every suite and run
 * names `head` and completed with success; every status context success. Anything else is not green.
 * 2026-12-16 (Codex review PR 114, family 45): a run with no commit id passed, and a finished planning job passed while
 * its workflow had not yet made the test jobs. A saved file is no record: --ci-json is gone.
 * 2026-12-16 (Codex check f114level, family 45): CI stands in only for tests (owner decision 2). `combined`: the combined
 * state GitHub gave with each page of statuses (each counts every context at that moment): any but success is not green.
 * Every answer is kept in ciAnswers: selectTests and planReview take no other.
 * Round 4 (main's steps 1 and 2, full-pr-review.md, Tests the main session runs): `jobs` are the check runs of every job
 * of the CI workflows at this commit that a push or a pull request starts (workflowJobs): each needs its own successful
 * check run of exactly its name, and one of them must be a test job. Workflows not read (a name made by an expression, a
 * matrix include, a called workflow): not green, the tests run here, with why (`jobsWhy`).
 */

/** The keys of a YAML block at its first indentation: [{ key, value, lines }]. Throws on a line it cannot read. */
function yamlKeys(lines) {
  const real = lines.filter((l) => l.trim() && l.trim() !== '---' && !/^\s*#/.test(l));
  const n = real.length ? /^ */.exec(real[0])[0].length : 0;
  const out = [];
  for (const l of real) {
    const m = /^( *)(['"]?)([\w-]+)\2[ \t]*:(?:[ \t]+(.*?))?[ \t]*$/.exec(l);
    if (m && m[1].length === n) out.push({ key: m[3], value: String(m[4] || '').replace(/\s+#.*$/, '').trim().replace(/^(['"])(.*)\1$/, '$2'), lines: [] });
    // A deeper line, or a list item at the key's own indentation (`steps:` then `- run: …`), belongs to the key above.
    else if (out.length && (/^ */.exec(l)[0].length > n || /^ *- /.test(l))) out.at(-1).lines.push(l);
    else throw new Error(`the line "${l.trim()}" could not be read`);
  }
  return out;
}

/**
 * The check runs of the jobs of one GitHub Actions workflow text: [{ name, tests }]; [] when no push or pull request
 * starts it. A job is named by its `name:` or its key; a matrix adds " (<values>)" for each combination of its lists.
 * `tests`: its key or block names a test word (main's step 2: a CI with no job that runs tests is no proof of the tests).
 * Throws, with why, when a name cannot be known here.
 */
const TEST_JOB = /(?:^|[^a-z])(?:tests?|specs?|pytest|jest|vitest|mocha|unit|integration|e2e)(?:[^a-z]|$)/i;
export function jobNamesOf(text) {
  const top = yamlKeys(String(text).replace(/\r/g, '').split('\n'));
  const on = top.find((k) => k.key === 'on');
  if (on && !/\b(?:push|pull_request(?:_target)?)\b/.test([on.value, ...on.lines].join('\n'))) return [];
  const jobs = top.find((k) => k.key === 'jobs');
  return (jobs ? yamlKeys(jobs.lines) : []).flatMap((job) => {
    const props = yamlKeys(job.lines);
    const get = (list, key) => list.find((k) => k.key === key);
    const name = get(props, 'name') ? get(props, 'name').value : job.key;
    if (get(props, 'uses')) throw new Error(`the job ${job.key} calls another workflow`);
    if (!name || name.includes('${{')) throw new Error(`the job ${job.key} has a name made by an expression`);
    const matrix = get(props, 'strategy') && get(yamlKeys(get(props, 'strategy').lines), 'matrix');
    const tests = TEST_JOB.test([job.key, ...job.lines].join('\n'));
    if (!matrix) return [{ name, tests }];
    if (matrix.value) throw new Error(`the matrix of ${job.key} is made by an expression`);
    let combos = [[]];
    for (const axis of yamlKeys(matrix.lines)) {
      if (['include', 'exclude'].includes(axis.key)) throw new Error(`the matrix of ${job.key} has an ${axis.key} list`);
      const flow = /^\[(.*)\]$/.exec(axis.value);
      const items = flow ? flow[1].split(',') : axis.value ? [null] : axis.lines.map((l) => (/^\s*-\s+(.*)$/.exec(l) || [null, null])[1]);
      const values = items.map((v) => (v === null ? null : v.replace(/\s+#.*$/, '').trim().replace(/^(['"])(.*)\1$/, '$2')));
      if (!values.length || values.some((v) => v === null || !v || /[{}[\]:]|\$\{\{/.test(v))) throw new Error(`the matrix list ${axis.key} of ${job.key} could not be read`);
      combos = combos.flatMap((c) => values.map((v) => [...c, v]));
    }
    return combos.map((c) => ({ name: `${name} (${c.join(', ')})`, tests }));
  });
}
/** The check run names of every workflow at commit `at` (.github/workflows/*.yml and *.yaml), each with its file. Throws
 *  when git fails or a workflow cannot be read (with why). */
export function workflowJobs(repo, at) {
  return gitOut(repo, ['ls-tree', '-r', '-z', '--name-only', at, '--', '.github/workflows/']).split('\0').filter((f) => /\.ya?ml$/i.test(f)).flatMap((file) => {
    try { return jobNamesOf(gitOut(repo, ['cat-file', 'blob', `${at}:${file}`])).map((j) => ({ ...j, file })); } catch (e) { throw new Error(`${file}: ${firstLine(e)}`); }
  });
}

const ciAnswers = new WeakSet();
const ciAnswer = (a) => { ciAnswers.add(a); return a; };
export function ciGreen({ head = '', checkSuites = [], checkRuns = [], statuses = [], combined = [], jobs = null, jobsWhy = '' } = {}) {
  const no = (why) => ciAnswer({ green: false, head, why, line: `not used — ${why}`, runs: [] });
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head)) return no('the commit is not known by its full id');
  if (!checkSuites.length) return no('GitHub lists no check suite on this commit');
  if (!checkRuns.length) return no('CI has no check run on this commit');
  for (const [kind, list] of [['check suite', checkSuites], ['check run', checkRuns]]) {
    for (const r of list) {
      const name = r.name || (r.app && r.app.slug) || r.id;
      if (r.head_sha !== head) return no(`the ${kind} "${name}" does not name this commit`);
      if (r.status !== 'completed') return no(`the ${kind} "${name}" is ${r.status || 'not finished'}`);
      if (r.conclusion !== 'success') return no(`the ${kind} "${name}" ended ${r.conclusion || 'with no result'}`);
    }
  }
  for (const s of statuses) if (s.state !== 'success') return no(`the status "${s.context}" is ${s.state}`);
  for (const state of combined) if (state !== 'success') return no(`GitHub's combined status of this commit is ${state || 'not given'}`);
  if (!Array.isArray(jobs)) return no(`the CI workflows at this commit could not be read (${jobsWhy || 'not read'}), so which jobs ran is not known`);
  if (!jobs.some((j) => j.tests)) return no('no CI job that a push or a pull request starts at this commit is a test job');
  const left = new Map();
  for (const r of checkRuns) left.set(r.name, (left.get(r.name) || 0) + 1);
  for (const j of jobs) {
    if (!left.get(j.name)) return no(`the job "${j.name}"${j.file ? ` of ${j.file}` : ''} has no check run of its own on this commit`);
    left.set(j.name, left.get(j.name) - 1);
  }
  const runs = checkRuns.filter((r) => jobs.some((j) => j.name === r.name)).map((r) => ({ name: r.name, url: r.html_url || r.details_url || '' }));
  const first = runs.find((r) => r.url) || runs[0];
  return ciAnswer({ green: true, head, why: '', runs, line: `${runs.length} check run(s) passed on ${head.slice(0, 12)}, for example "${first.name}"${first.url ? ` (${first.url})` : ''}` });
}

const ghApi = (url) => {
  const r = spawnSync('gh', ['api', url], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`gh api ${url} failed`);
  return JSON.parse(r.stdout);
};

/** CI's answer for a commit from GitHub: every page of its check suites, check runs and statuses, up to GitHub's count. */
export function readCi({ head = '', gh = '', api = ghApi, jobs = null, jobsWhy = '' } = {}) {
  if (!gh) return ciGreen({ head });
  // f114level: the list can change between pages (a context moves to page one, a run is redone): an entry with no id or
  // read twice means one was not read; the combined state of each page of statuses is kept for ciGreen.
  const combined = [];
  const every = (what, key) => {
    const got = [];
    const seen = new Set();
    for (let n = 1; n <= 50; n++) {
      const d = api(`repos/${gh}/commits/${head}/${what}?per_page=100&page=${n}`) || {};
      const list = Array.isArray(d[key]) ? d[key] : [];
      for (const e of list) {
        if (!e || !Number.isInteger(e.id)) throw new Error(`GitHub gave an entry of the ${what} with no id`);
        if (seen.has(e.id)) throw new Error(`GitHub gave an entry of the ${what} twice while its pages were read; the list changed`);
        seen.add(e.id);
      }
      got.push(...list);
      if (!Number.isInteger(d.total_count)) throw new Error(`GitHub gave no count of the ${what}`);
      if (what === 'status' && d.total_count > 0) combined.push(d.state);
      if (got.length === d.total_count) return got;
      if (got.length > d.total_count || !list.length) throw new Error(`GitHub gave ${got.length} of ${d.total_count} ${what}`);
    }
    throw new Error(`more than 50 pages of ${what}`);
  };
  try {
    return ciGreen({ head, checkSuites: every('check-suites', 'check_suites'), checkRuns: every('check-runs', 'check_runs'), statuses: every('status', 'statuses'), combined, jobs, jobsWhy });
  } catch (e) { return ciAnswer({ green: false, head, why: e.message, line: `not used — ${e.message}`, runs: [] }); }
}

/** The tests line of the plan and the report: what runs here, or the CI run it relies on. */
export function testsLine(sel, place) {
  const where = place && place.where === 'second-pc' ? `on the second PC (${place.host})` : 'on this PC';
  if (sel.mode === 'ci') return `TESTS: none run again — ${sel.why[0]}; only the CI-skipped tests that cover the changed code run, ${where}`;
  if (sel.mode === 'today') return `TESTS: today's rules ${where} — ${sel.why[0]}; the full suite is not run again; the changed files' tests, the CI-skipped tests that cover the changed code and the proof tests run`;
  if (sel.mode === 'none') return `TESTS: none — ${sel.why[0]}`;
  if (sel.mode === 'all') return `TESTS: the whole suite ${where} — ${sel.why.join('; ')}`;
  return `TESTS: ${sel.files.length} test file(s) ${where}: ${sel.files.join(', ')}${sel.why.length ? ` (${sel.why.join('; ')})` : ''}`;
}

/**
 * The whole plan of a review: level, reviewers, tests, proofs and place. `probe` and `env` reach review-place.mjs.
 * `gh` (owner/repo): read CI's answer from GitHub (readCi, through `api`) for the plan's own commit; without it CI is
 * not used. Returns { level, plan, tests, place, lines }.
 * 2026-12-16 (Codex check f114level, family 45): the plan takes no CI answer from its caller (a `ci` that only said
 * green skipped the tests); it reads GitHub itself for the full id it resolved once, so CI and the plan are of one
 * commit even when the branch moves while GitHub is read.
 */
export async function planReview({ repo: dir, from, at: name, gh = '', api, env = process.env, probe, notes = '' } = {}) {
  const repo = topOf(dir);
  // The plan is for one exact commit (family 46): its full id, or the name as given when it is no commit (the level is
  // then full, not sure).
  // f114level: only an id git resolved is a commit; forty zeros that git cannot resolve open no record.
  let at = name, resolved = false;
  try {
    const full = gitOut(repo, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`]).trim();
    if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(full)) { at = full; resolved = true; }
  } catch { /* no commit */ }
  let jobs = null, jobsWhy = '';
  try { jobs = gh && resolved ? workflowJobs(repo, at) : null; } catch (e) { jobsWhy = firstLine(e); }
  const ci = gh && resolved ? readCi({ head: at, gh, api, jobs, jobsWhy }) : null;
  const level = levelOf(repo, from, at);
  const plan = PLANS[level.level];
  const readMany = (files) => {
    const blobs = catBatch(repo, files.map((f) => `${at}:${f}`));
    return new Map(files.map((f, i) => { if (!blobs[i]) throw new Error(`${f} could not be read at ${at.slice(0, 12)}`); return [f, blobs[i].toString('utf8')]; }));
  };
  const tests = selectTests({
    changed: level.changed, gone: level.gone || [], level: level.level, ci, readMany,
    find: (word, imports) => (imports ? grepAt(repo, at, ['-i', '-E', '-e', importLine(word)]) : testsNaming(repo, at, word)),
    aliases: () => aliasSettings(repo, at), list: () => gitOut(repo, ['ls-tree', '-r', '-z', '--name-only', at]).split('\0').filter(Boolean),
  });
  const { reviewPlace } = await import('./review-place.mjs');
  const place = reviewPlace({ top: repo, env, probe });
  const lines = [
    `LEVEL: ${level.level} — ${level.why}`,
    `REVIEWERS: ${plan.reviewersText}`,
    testsLine(tests, place),
    `PROOFS: ${plan.proofsText}`,
    place.line,
  ];
  if (notes) {
    fs.mkdirSync(notes, { recursive: true });
    const put = (file, data) => { const temp = `${file}.${process.pid}.tmp`; fs.writeFileSync(temp, JSON.stringify(data, null, 2) + '\n'); fs.renameSync(temp, file); };
    // 2026-12-16 (Codex review PR 114, family 46): the plan opens a fresh record for its commit. The stages of an earlier
    // review are moved aside (kept, never counted) and review-stages.json starts empty with this commit's id; an empty
    // findings-<commit>.json is made when this commit has none, so a clean review can finish. A findings file of the
    // same commit is kept: a fresh plan never drops a finding. A name that is no commit opens no record (no verdict).
    // 2026-12-16 (Codex check f114level, family 46): the plan changes the record under the stage writers' own lock
    // (review-reply.mjs inRecord), so a writer that read the old record saves before the plan, never over the new
    // record. A findings file of the commit that is no findings record (findings not a list) is kept as it is, and no
    // record opens: no verdict until it is fixed or moved away. Each record not opened says why on a RECORD: line.
    const stages = path.join(notes, STAGES_FILE);
    const findings = path.join(notes, `findings-${at}.json`);
    const bad = resolved ? notFindingsRecord(findings) : '';
    if (!resolved) lines.push(`RECORD: not opened — ${name} is not a commit git can resolve here; no review record, no verdict`);
    else if (bad) lines.push(`RECORD: not opened — ${path.basename(findings)} is no findings record (${bad}); it is kept as it is: fix it or move it away, then plan again`);
    // Round 4: a step an earlier plan of this commit recorded as not run is cleared only by its retry: it becomes an open
    // stage of the new plan ("retry <step>", its id on a RETRY: line), so the review stays unfinished until that stage
    // ends done (review-reply.mjs stage end --id). The old list is kept aside (review-skipped.before-<stamp>.json); the
    // findings stay. Both writers' locks are held before anything moves; the stages are written before the list is cleared.
    await underLock(stages, 'stage', async () => {
      const stamp = `${Date.now()}-${process.pid}`;
      const open = (work) => (resolved && !bad ? underLock(findings, 'findings', work) : work());
      await open(() => {
        // A retry an earlier plan of this commit opened and that did not end done stays open on this plan too.
        let before = [];
        try { const r = JSON.parse(fs.readFileSync(stages, 'utf8')); if (r.at === at && Array.isArray(r.stages)) before = r.stages.filter((s) => s && s.retry && !(s.end && s.status === 'done')).map((s) => ({ step: String(s.name).slice(6), why: s.retry })); } catch { before = []; }
        if (fs.existsSync(stages)) fs.renameSync(stages, path.join(notes, `review-stages.before-${stamp}.json`));
        if (!resolved || bad) return;
        const d = !fs.existsSync(findings) ? null : notFindingsRecord(findings) ? { skipped: [] } : JSON.parse(fs.readFileSync(findings, 'utf8'));
        const old = d && Array.isArray(d.skipped) ? d.skipped : [];
        const retry = [...before, ...old].map((s) => ({ id: crypto.randomBytes(6).toString('hex'), name: `retry ${String(s.step).replace(/\s+/g, ' ')}`, kind: 'other', start: Date.now(), end: 0, status: 'running', retry: String(s.why).replace(/\s+/g, ' ') }));
        put(stages, { version: 1, at, stages: retry });
        if (!d) put(findings, { findings: [], skipped: [] });
        else if (old.length) {
          put(path.join(notes, `review-skipped.before-${stamp}.json`), { at, skipped: old });
          put(findings, { ...d, skipped: [] });
        }
        for (const s of retry) lines.push(`RETRY: "${s.name.slice(6)}" did not run before (${s.retry}); its stage ${s.id} is open on this plan: run the step, then review-reply.mjs stage end --notes <notes> --id ${s.id}`);
      });
      put(path.join(notes, PLAN_FILE), { version: 1, from, at, level: level.level, why: level.why, plainWhy: level.plainWhy, reviewers: plan.reviewers, tests: { mode: tests.mode, files: tests.files, ci: tests.ci ? tests.ci.line : '' }, place: { where: place.where, host: place.host || '' }, lines });
    });
  }
  return { level, plan, tests, place, lines };
}

/** Why an existing findings file is no findings record ({ findings: [...], skipped?: [...] }), or '' (none, or a record). */
function notFindingsRecord(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return e.code === 'ENOENT' ? '' : `it cannot be read: ${e.code || firstLine(e)}`; }
  let d;
  try { d = JSON.parse(text); } catch { return 'it is not JSON'; }
  if (!d || typeof d !== 'object' || Array.isArray(d)) return 'it is no object';
  if (!Array.isArray(d.findings)) return 'its findings are not a list';
  if ('skipped' in d && !Array.isArray(d.skipped)) return 'its skipped steps are not a list';
  if (d.findings.some((f) => !f || typeof f !== 'object' || Array.isArray(f))) return 'a finding is no object';
  return '';
}

/** Runs `work` holding a record's lock file (`<record>.lock`, as review-reply.mjs's and pr-findings.mjs's writers take it). */
async function underLock(record, what, work) {
  const lock = `${path.resolve(record)}.lock`;
  for (const until = Date.now() + 10000; ;) {
    try { fs.closeSync(fs.openSync(lock, 'wx')); break; } catch (e) {
      if (e.code !== 'EEXIST' || Date.now() > until) throw new Error(`the ${what} record is busy (${lock}); no review record was opened. Remove that file only when no ${what} command runs.`);
      await new Promise((done) => setTimeout(done, 25));
    }
  }
  try { return await work(); } finally { fs.rmSync(lock, { force: true }); }
}

function argsOf(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') { o.json = true; continue; }
    if (a.startsWith('--')) { const v = argv[i + 1]; if (v === undefined || v.startsWith('--')) throw new Error(`${a} needs a value`); o[a.slice(2)] = v; i++; }
    else o._.push(a);
  }
  return o;
}

export const USAGE = 'usage: review-level.mjs level --repo <worktree> --from <OLD> --at <NEW> [--json]\n       review-level.mjs plan --repo <worktree> --from <OLD> --at <NEW> [--notes <dir>] [--gh <owner/repo>]';

if (isMain(import.meta.url)) {
  let o;
  try { o = argsOf(process.argv.slice(2)); } catch (e) { process.stderr.write(`${e.message}\n${USAGE}\n`); process.exitCode = 2; }
  if (o) {
    const cmd = o._[0];
    if (!['level', 'plan'].includes(cmd) || !o.repo || !o.from || !o.at) { process.stderr.write(USAGE + '\n'); process.exitCode = 2; }
    else if (cmd === 'level') {
      const l = levelOf(path.resolve(o.repo), o.from, o.at);
      process.stdout.write((o.json ? JSON.stringify(l) : `LEVEL: ${l.level} — ${l.why}`) + '\n');
    } else {
      planReview({ repo: path.resolve(o.repo), from: o.from, at: o.at, gh: o.gh || '', notes: o.notes ? path.resolve(o.notes) : '' })
        .then((r) => process.stdout.write(r.lines.join('\n') + '\n'), (e) => { process.stderr.write(`PLAN: not made — ${firstLine(e)}\n`); process.exitCode = 1; });
    }
  }
}
