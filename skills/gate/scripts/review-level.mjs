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
// 2026-12-16 (Codex review PR 114, family 43): no risk is guessed from path words here any more (SignIn split into "sign"
// and "in"; hooks, a DbContext, an upload and client types were on no list). The risk is size-check.mjs's own answer for
// the range: it reads the changed code, as a task's diff is sized. Small or medium only when git's own --raw and
// --numstat list every changed file as a plain text file (a plain name; added, changed or deleted; a regular file whose
// mode did not change; lines git counts; no NUL byte in either side), size-check read the same files, and it sized them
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
import { execFileSync, spawnSync } from 'node:child_process';
import { sizeTask, fileKind, SIGNALS } from './size-check.mjs';
import { TEST_FILE } from './check-ticket-lines.mjs';
import { isMain } from './is-main.mjs';

export const LEVELS = Object.freeze(['small', 'medium', 'full']);
export const LIMITS = Object.freeze({ small: { lines: 100, files: 8 }, medium: { lines: 400, files: 30 } });
export const PLAN_FILE = 'review-plan.json';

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

// 2026-12-16 (coordinator, family 43): b35114a's name lists come back as an extra trigger for full only. Each entry is a
// plain substring of the whole path in any case, never a split word (SignIn.cs holds "signin"), so a name can only raise
// the level: `display.ts` ("pay") and `keyboard.ts` ("key") are full too. "hook" and "upload" are new (hooks/stop-gate.js
// and FileUpload.cs were on no list).
export const RISKY_NAMES = Object.freeze({
  auth: ['auth', 'login', 'logout', 'signin', 'signup', 'oidc', 'saml', 'jwt', 'passw', 'identity', 'session', 'credential', 'token', 'sso', 'mfa', 'otp', '2fa'],
  payments: ['pay', 'billing', 'invoice', 'checkout', 'refund', 'wallet', 'stripe', 'pric', 'subscription', 'ledger', 'currency', 'money', 'charge'],
  permissions: ['permission', 'polic', 'rbac', 'tenant', 'privilege', 'acl', 'role', 'claim', 'access', 'guard', 'grant', 'hook'],
  secrets: ['secret', 'vault', 'key', 'cert', 'env', 'pem', 'pfx', 'p12', 'jks', 'crt', 'appsettings', 'web.config'],
  migrations: ['migrat', 'flyway', 'liquibase', 'alembic', '.sql', 'schema', 'modelsnapshot'],
  'public API contracts': ['contract', 'openapi', 'swagger', 'graphql', 'gql', 'controller', 'endpoint', 'api', 'dto', 'proto'],
  'file handling': ['upload'],
});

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
  for (const [area, words] of Object.entries(RISKY_NAMES)) {
    const hit = files.map((f) => f.name).filter((n) => words.some((w) => n.toLowerCase().includes(w)));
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
  if (!blobs.length) return false;
  const r = spawnSync('git', ['cat-file', '--batch'], { cwd: repo, input: blobs.join('\n') + '\n', windowsHide: true, maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0 || !r.stdout) return true;
  let at = 0;
  for (let n = 0; n < blobs.length; n++) {
    const end = r.stdout.indexOf(10, at);
    const [, type, bytes] = end < 0 ? [] : r.stdout.subarray(at, end).toString().split(' ');
    const body = r.stdout.subarray(end + 1, end + 1 + Number(bytes));
    if (type !== 'blob' || body.length !== Number(bytes) || body.includes(0)) return true;
    at = end + 1 + body.length + 1;
  }
  return false;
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

/** The level of the diff OLD..NEW in a repository. Never throws: a change not read whole is full, with why. */
export function levelOf(repo, from, at) {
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
const TEST_LIKE = /(?:^|\/)(?:__tests?__|tests?|specs?|e2e)\/|[._-](?:tests?|specs?)\.[^/]+$|(?:^|\/)test_[^/]+$|_test\.[^/]+$/i;
/** True for a file that may be test code: TEST_FILE, or a test place or name (TEST_LIKE). */
export const isTestLike = (f) => TEST_FILE.test(slash(f)) || TEST_LIKE.test(slash(f));
// A file a test runner runs by its own name or place: *.test.js, *.spec.ts, a file in __tests__, test_*.py, *_test.py.
// Only such a changed file counts as the test of a changed file; a helper next to the tests does not.
const RUNNABLE = /(?:[._-](?:test|spec)s?\.[cm]?[jt]sx?$|(?:^|\/)__tests__\/.+\.[cm]?[jt]sx?$|(?:^|\/)test_[^/]*\.py$|_test\.py$)/i;

/** The test files at commit `at` that name `word` as a word, any case (git grep reads every file). Throws when git fails. */
export function testsNaming(repo, at, word) {
  const r = spawnSync('git', ['grep', '-l', '-z', '-i', '-w', '-F', '-e', word, at, '--'], { cwd: repo, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (r.status === 1 && !r.stderr) return [];
  if (r.status !== 0) throw new Error(`git grep failed (${String(r.stderr || r.error || '').split('\n')[0]})`);
  return r.stdout.split('\0').filter(Boolean).map((l) => l.slice(at.length + 1)).filter(isTestLike);
}

// The settings that let an import name another file than the one it reaches (tsconfig or jsconfig paths, a bundler or
// Jest alias, Babel's module-resolver, package.json imports and exports). With one at NEW, a word search can miss a test
// that imports a changed file by another name (`@basket` for src/cart.ts): not sure.
const ALIAS_WORDS = 'alias|moduleNameMapper|module-resolver|moduleDirectories|modulePaths|"paths"|"imports"|"exports"';
const ALIAS_FILES = [':(glob)**/tsconfig*.json', ':(glob)**/jsconfig*.json', ':(glob)**/package.json', ':(glob)**/*.config.*', ':(glob)**/.babelrc*', ':(glob)**/.swcrc'];
/** The settings files at commit `at` that may rename an import (ALIAS_WORDS). Throws when git fails. */
export function aliasSettings(repo, at) {
  const r = spawnSync('git', ['grep', '-l', '-z', '-I', '-i', '-E', '-e', ALIAS_WORDS, at, '--', ...ALIAS_FILES], { cwd: repo, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (r.status === 1 && !r.stderr) return [];
  if (r.status !== 0) throw new Error(`git grep failed (${String(r.stderr || r.error || '').split('\n')[0]})`);
  return r.stdout.split('\0').filter(Boolean).map((l) => l.slice(at.length + 1)).sort();
}

const noExt = (p) => p.replace(/\.(?:d\.ts|[cm]?[jt]sx?|py)$/i, '');
const nameWithoutExt = (f) => path.posix.basename(slash(f)).replace(/\.[^.]+$/, '');
/** A JavaScript, TypeScript or Python text without its comments, only to read its import lines. */
const codeOnly = (text, py) => (py ? String(text).replace(/#.*$/gm, '') : String(text).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1'));
// A relative module path in an import, a re-export, a dynamic import, a require or a test runner's mock.
const JS_SPEC = /(?:\bfrom|\bimport|\b(?:require|import|(?:jest|vi)\.(?:mock|doMock|requireActual|importActual))\s*\()\s*(['"])(\.{1,2}\/[^'"\n]*)\1/g;

/** The modules a Python test imports, as paths without .py: `from . import a` and `from .a import x` from its folder. */
function pyModules(test, text) {
  const dir = path.posix.dirname(test);
  const out = [];
  const add = (p, absolute) => { const n = path.posix.normalize(p); out.push(n); if (absolute) out.push(`src/${n}`); };
  const base = (dotted) => {
    const m = /^(\.*)([\w.]*)$/.exec(dotted);
    if (!m) return null;
    const rest = m[2] ? m[2].split('.').filter(Boolean).join('/') : '';
    if (!m[1]) return { at: rest, absolute: true };
    let from = dir;
    for (let i = 1; i < m[1].length; i++) from = path.posix.dirname(from);
    return { at: rest ? `${from}/${rest}` : from, absolute: false };
  };
  const t = codeOnly(text, true);
  for (const m of t.matchAll(/^[ \t]*from[ \t]+(\.*[\w.]*)[ \t]+import[ \t]+(\([^)]*\)|[^\n;]+)/gm)) {
    const b = base(m[1]);
    if (!b) continue;
    if (b.at && m[1].replace(/\./g, '')) add(b.at, b.absolute);
    for (const part of m[2].replace(/[()]/g, '').split(',')) {
      const name = part.trim().split(/\s+as\s+/)[0].trim();
      if (/^\w+$/.test(name)) add(b.at ? `${b.at}/${name}` : name, b.absolute);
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

/** True when the text of test file `test` imports `file` itself (resolved by path, never by a word). */
export function importsFile(test, text, file) {
  const want = noExt(slash(file));
  if (JS.test(test) && JS.test(file)) {
    for (const m of codeOnly(text, false).matchAll(JS_SPEC)) {
      if (noExt(path.posix.normalize(path.posix.join(path.posix.dirname(test), m[2]))) === want) return true;
    }
    return false;
  }
  if (PY.test(test) && PY.test(file)) return pyModules(test, text).includes(want);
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
 * setting that renames modules, a deleted code file or a test that cannot be read: the whole suite.
 */
export function selectTests({ changed = null, gone = [], find = () => { throw new Error('no search'); }, read = () => { throw new Error('no reader'); }, aliases = () => { throw new Error('no search'); }, level = 'full', ci = null } = {}) {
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
  const picked = new Set();
  const isGone = (f) => gone.map(slash).includes(f);
  const runnable = code.filter((f) => isTestLike(f) && RUNNABLE.test(f) && !isGone(f));
  if (code.some((f) => JS.test(f))) {
    let set;
    try { set = aliases(); } catch (e) { return all(`the import settings could not be searched (${firstLine(e)}); not sure`); }
    if (set.length) return all(`${set[0]} may make an import name another file (an alias, paths, imports or exports setting); not sure which tests reach the changed JavaScript or TypeScript`);
  }
  const texts = new Map();
  for (const f of code) {
    const stem = stemOf(f);
    if ((!JS.test(f) && !PY.test(f)) || !stem || stem === 'index' || stem === '__init__') return all(`not sure which tests reach ${f} (only a JavaScript, TypeScript or Python module named in its importers is found)`);
    const test = isTestLike(f);
    if (isGone(f) && !test) return all(`${f} is deleted; not sure which tests reached it`);
    if (isGone(f)) continue;
    let hits = [];
    try { for (const word of new Set([stem, nameWithoutExt(f).toLowerCase()])) hits.push(...find(word)); } catch (e) { return all(`the test files could not be searched (${firstLine(e)}); not sure`); }
    hits = hits.map(slash);
    // Owner: "every change has a test": a changed runnable test, a changed helper that a runnable test names, or a file a
    // changed runnable test imports.
    if (test && !RUNNABLE.test(f) && !hits.some((t) => RUNNABLE.test(t))) return all(`no runnable test file names the changed test helper ${f}; not sure`);
    if (!test) {
      let covered = false;
      try {
        covered = runnable.some((t) => {
          if (!texts.has(t)) texts.set(t, read(t));
          return importsFile(t, texts.get(t), f);
        });
      } catch (e) { return all(`a changed test file could not be read (${firstLine(e)}); not sure`); }
      if (!covered) return all(`no runnable test file the PR changes imports ${f}; not sure`);
    }
    if (test) picked.add(f);
    for (const t of hits) picked.add(t);
  }
  const files = [...picked].sort();
  if (!files.length) return all('no changed test file is left; not sure');
  return { mode: 'some', files, why: [] };
}

/**
 * Did the PR's own CI pass on exactly this commit (item 4)? GitHub's own record of the commit: `checkSuites` (a workflow
 * run is one; it completes only when every job it makes has finished), `checkRuns` (the jobs) and `statuses` (status
 * contexts). Only the plain case passes: `head` is a full commit id; at least one suite and one run; every suite and run
 * names `head` and completed with success; every status context success. Anything else is not green.
 * 2026-12-16 (Codex review PR 114, family 45): a run with no commit id passed, and a finished planning job passed while
 * its workflow had not yet made the test jobs. A saved file is no record: --ci-json is gone.
 * 2026-12-16 (Codex check f114level, family 45): CI stands in only for tests (owner decision 2): at least one check run
 * is a test job by its name (TEST_JOB); a green lint job alone is no proof. `combined`: the combined state GitHub gave
 * with each page of statuses (each counts every context at that moment): any but success is not green. Every answer is
 * kept in ciAnswers: selectTests and planReview take no other.
 */
const TEST_JOB = /(?:^|[^a-z])(?:tests?|specs?|pytest|jest|vitest|mocha|unit|integration|e2e)(?:[^a-z]|$)/i;
const ciAnswers = new WeakSet();
const ciAnswer = (a) => { ciAnswers.add(a); return a; };
export function ciGreen({ head = '', checkSuites = [], checkRuns = [], statuses = [], combined = [] } = {}) {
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
  const tests = checkRuns.filter((r) => TEST_JOB.test(String(r.name || '')));
  if (!tests.length) return no(`no check run on this commit is a test job by its name (${checkRuns.slice(0, 3).map((r) => `"${r.name}"`).join(', ')})`);
  const runs = tests.map((r) => ({ name: r.name, url: r.html_url || r.details_url || '' }));
  const first = runs.find((r) => r.url) || runs[0];
  return ciAnswer({ green: true, head, why: '', runs, line: `${runs.length} check run(s) passed on ${head.slice(0, 12)}, for example "${first.name}"${first.url ? ` (${first.url})` : ''}` });
}

const ghApi = (url) => {
  const r = spawnSync('gh', ['api', url], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`gh api ${url} failed`);
  return JSON.parse(r.stdout);
};

/** CI's answer for a commit from GitHub: every page of its check suites, check runs and statuses, up to GitHub's count. */
export function readCi({ head = '', gh = '', api = ghApi } = {}) {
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
    return ciGreen({ head, checkSuites: every('check-suites', 'check_suites'), checkRuns: every('check-runs', 'check_runs'), statuses: every('status', 'statuses'), combined });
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
export async function planReview({ repo, from, at: name, gh = '', api, env = process.env, probe, notes = '' } = {}) {
  // The plan is for one exact commit (family 46): its full id, or the name as given when it is no commit (the level is
  // then full, not sure).
  // f114level: only an id git resolved is a commit; forty zeros that git cannot resolve open no record.
  let at = name, resolved = false;
  try {
    const full = gitOut(repo, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`]).trim();
    if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(full)) { at = full; resolved = true; }
  } catch { /* no commit */ }
  const ci = gh && resolved ? readCi({ head: at, gh, api }) : null;
  const level = levelOf(repo, from, at);
  const plan = PLANS[level.level];
  const tests = selectTests({ changed: level.changed, gone: level.gone || [], find: (word) => testsNaming(repo, at, word), read: (file) => gitOut(repo, ['cat-file', 'blob', `${at}:${file}`]), aliases: () => aliasSettings(repo, at), level: level.level, ci });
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
    const { STAGES_FILE } = await import('./review-reply.mjs');
    const stages = path.join(notes, STAGES_FILE);
    const findings = path.join(notes, `findings-${at}.json`);
    const bad = resolved ? notFindingsRecord(findings) : '';
    if (!resolved) lines.push(`RECORD: not opened — ${name} is not a commit git can resolve here; no review record, no verdict`);
    else if (bad) lines.push(`RECORD: not opened — ${path.basename(findings)} is no findings record (${bad}); it is kept as it is: fix it or move it away, then plan again`);
    await underStageLock(stages, () => {
      if (fs.existsSync(stages)) fs.renameSync(stages, path.join(notes, `review-stages.before-${Date.now()}-${process.pid}.json`));
      if (resolved && !bad) {
        put(stages, { version: 1, at, stages: [] });
        try { fs.writeFileSync(findings, JSON.stringify({ findings: [], skipped: [] }, null, 2) + '\n', { flag: 'wx' }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
      }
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

/** Runs `work` holding the stage record's lock file (`<record>.lock`, as review-reply.mjs's writers take it). */
async function underStageLock(record, work) {
  const lock = `${record}.lock`;
  for (const until = Date.now() + 10000; ;) {
    try { fs.closeSync(fs.openSync(lock, 'wx')); break; } catch (e) {
      if (e.code !== 'EEXIST' || Date.now() > until) throw new Error(`the stage record is busy (${lock}); no review record was opened. Remove that file only when no stage command runs.`);
      await new Promise((done) => setTimeout(done, 25));
    }
  }
  try { return work(); } finally { fs.rmSync(lock, { force: true }); }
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
      try {
        const r = await planReview({ repo: path.resolve(o.repo), from: o.from, at: o.at, gh: o.gh || '', notes: o.notes ? path.resolve(o.notes) : '' });
        process.stdout.write(r.lines.join('\n') + '\n');
      } catch (e) { process.stderr.write(`PLAN: not made — ${firstLine(e)}\n`); process.exitCode = 1; }
    }
  }
}
