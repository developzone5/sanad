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
// No code here reads free wording. The risky areas are a fixed list of path words and file names; a path is read as its
// words (folders, file name and camelCase parts), so `UserAuthService.cs` is the words user, auth, service.
//
// Lines of real code: every added or removed line of every changed file but prose (README, *.md), that is not blank and
// not only a `//` or `/* */` comment. Tests, data and lock files count too: more lines only ever give a fuller level.
// Files: every changed file, renamed, deleted and binary ones included. A binary file, or a diff that cannot be read, is
// "not sure": the level is full.
//
//   node review-level.mjs level --repo <worktree> --from <OLD> --at <NEW> [--json]
//   node review-level.mjs plan  --repo <worktree> --from <OLD> --at <NEW> [--notes <dir>] [--ci-json <file> | --gh <owner/repo>]
//        prints the LEVEL:, REVIEWERS:, TESTS:, PROOFS: and PLACE: lines, and saves <notes>/review-plan.json
// Exit 0: done. 2: a wrong call.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { readDiff, fileKind, codeOnly } from './size-check.mjs';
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
    testsText: 'the tests of the touched files (a changed test file, or a test file named after a changed file)',
    proofsText: 'a separate checking session for each P0 and P1 finding, and a failing proof test for each real one',
  },
  medium: {
    reviewers: 2,
    reviewersText: 'two independent reviewers (both engines; with one engine signed in, two separate sessions of it)',
    tests: 'affected',
    testsText: 'the affected tests (the tests of the touched files, and every test file that imports a changed file)',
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

// The risky areas (item 1). A path word that starts with one of `starts`, or equals one of `words`, or a path that one
// of `files` matches, puts the change in that area. The list is wide on purpose: a wrong "risky" costs a full review, a
// wrong "not risky" skips one.
export const AREAS = Object.freeze({
  auth: {
    starts: ['auth', 'login', 'logout', 'signin', 'signup', 'oauth', 'oidc', 'saml', 'jwt', 'password', 'passwd', 'keycloak', 'identity', 'session', 'credential', 'token'],
    words: ['sso', 'mfa', 'otp', 'totp', '2fa'],
    files: [],
  },
  payments: {
    starts: ['payment', 'payout', 'paypal', 'billing', 'invoice', 'checkout', 'refund', 'wallet', 'stripe', 'pricing', 'subscription', 'ledger', 'currency', 'money'],
    words: ['pay', 'price', 'prices', 'charge', 'charges'],
    files: [],
  },
  permissions: {
    starts: ['permission', 'authoriz', 'polic', 'rbac', 'tenant', 'privilege'],
    words: ['acl', 'acls', 'role', 'roles', 'claim', 'claims', 'access', 'guard', 'guards', 'grant', 'grants'],
    files: [],
  },
  secrets: {
    starts: ['secret', 'credential', 'vault', 'certificate', 'keystore', 'apikey'],
    words: ['key', 'keys', 'cert', 'certs', 'env', 'pem', 'pfx', 'p12', 'jks'],
    files: [/(?:^|\/)appsettings[^/]*\.json$/i, /(?:^|\/)web\.config$/i, /\.(?:pem|key|pfx|p12|crt|jks)$/i],
  },
  migrations: {
    starts: ['migrat', 'flyway', 'liquibase', 'alembic'],
    words: [],
    files: [/\.sql$/i, /(?:^|\/)schema\.prisma$/i, /ModelSnapshot\.cs$/i, /(?:^|\/)db\/schema\.rb$/i],
  },
  'public API contracts': {
    starts: ['contract', 'openapi', 'swagger', 'graphql', 'controller', 'endpoint'],
    words: ['api', 'apis', 'dto', 'dtos', 'proto', 'protos', 'schema', 'schemas'],
    files: [/\.(?:proto|graphql|gql)$/i],
  },
});

const slash = (p) => String(p || '').replace(/\\/g, '/');

/** The words of a path: its folders, file name and extensions, split at every non-letter-or-digit and at camelCase. */
export function pathWords(file) {
  return slash(file)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** The risky areas a path is in: [] when none. */
export function areasOf(file) {
  const words = pathWords(file);
  const out = [];
  for (const [area, rule] of Object.entries(AREAS)) {
    const hit = words.some((w) => rule.starts.some((s) => w.startsWith(s)) || rule.words.includes(w)) || rule.files.some((re) => re.test(slash(file)));
    if (hit) out.push(area);
  }
  return out;
}

/** The lines of real code in a list of lines: not blank, not only a comment (item 1). */
export function realLines(lines) {
  return lines.filter((l) => {
    const code = codeOnly(l).replace(/\/\*.*$/, '').trim();
    return code !== '' && !/^\*+\/?$/.test(code);
  }).length;
}

/**
 * The level of a change, from its files. `files`: [{ name, oldName?, added: [], removed: [] }] (size-check.mjs readDiff);
 * `binary`, `renamed`: the names readDiff puts apart ("old → new" for a rename); `unsure`: reasons the diff could not be
 * read whole. Returns { level, lines, files, areas: [{ area, files }], unsure: [], why, plainWhy }.
 */
export function pickLevel({ files = [], binary = [], renamed = [], unsure = [] } = {}) {
  const names = new Set();
  const risky = new Map();
  const note = (name) => {
    names.add(name);
    for (const a of areasOf(name)) { if (!risky.has(a)) risky.set(a, []); if (!risky.get(a).includes(name)) risky.get(a).push(name); }
  };
  let lines = 0;
  for (const f of files) {
    note(f.name);
    if (f.oldName && f.oldName !== f.name) for (const a of areasOf(f.oldName)) { if (!risky.has(a)) risky.set(a, []); risky.get(a).push(f.oldName); }
    if (fileKind(f.name) === 'doc') continue;
    lines += realLines(f.added || []) + realLines(f.removed || []);
  }
  for (const r of renamed) for (const n of String(r).split(' → ')) note(n.trim());
  const notSure = [...unsure];
  for (const b of binary) { note(b); notSure.push(`a binary file (${b}) has no lines to count`); }
  const count = names.size;
  const areas = [...risky.entries()].map(([area, list]) => ({ area, files: list }));
  const counted = `${lines} line${lines === 1 ? '' : 's'} of real code in ${count} file${count === 1 ? '' : 's'}`;
  const result = (level, why, plainWhy) => ({ level, lines, files: count, areas, unsure: notSure, why, plainWhy });
  if (notSure.length) return result('full', `${counted}; not sure: ${notSure.join('; ')}`, `${counted}, not sure of every file`);
  if (areas.length) {
    const kinds = areas.map((a) => a.area).join(', ');
    return result('full', `${counted}; touches a risky area: ${areas.map((a) => `${a.area} (${a.files.join(', ')})`).join('; ')}`, `${counted}, touches ${kinds}`);
  }
  if (!count) return result('full', 'no changed file was found; not sure', 'no changed file was found');
  const s = LIMITS.small, m = LIMITS.medium;
  if (lines <= s.lines && count <= s.files) return result('small', `${counted} (small: at most ${s.lines} and ${s.files}), no risky area`, `${counted}, no risky area`);
  if (lines <= m.lines && count <= m.files) return result('medium', `${counted} (medium: at most ${m.lines} and ${m.files}), no risky area`, `${counted}, no risky area`);
  return result('full', `${counted} (more than medium: ${m.lines} and ${m.files})`, `${counted}, larger than medium`);
}

/** The level of the diff OLD..NEW in a repository. Never throws: an unreadable diff is full, with why. */
export function levelOf(repo, from, at) {
  const extra = {};
  let files;
  try { files = readDiff(repo, { from, at }, extra); }
  catch (e) { return pickLevel({ unsure: [`the diff could not be read (${String(e.message || e).split('\n')[0]})`] }); }
  return pickLevel({ files, binary: extra.binary || [], renamed: extra.renamed || [] });
}

/** The verdict line's level part: "small review: 40 lines of real code in 3 files, no risky area" (no file name). */
export const levelPhrase = (l) => `${l.level} review: ${l.plainWhy}`;

// ---- item 4: which tests run ----

const JS = /\.[cm]?[jt]sx?$/i;
const PY = /\.py$/i;
const EXTS = ['', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx', '/index.js', '/index.ts', '/index.mjs', '/index.tsx'];

/** A file's name without its folder, extension and test marks: Foo.test.ts, FooTests.cs, test_foo.py → foo. */
export function stemOf(file) {
  let b = path.posix.basename(slash(file)).replace(/\.[^.]+$/, '');
  b = b.replace(/[._-](?:test|tests|spec|specs)$/i, '').replace(/(?:Tests?|Specs?)$/, '').replace(/^test_/i, '');
  return b.toLowerCase();
}

/** The relative modules a JS or Python test file imports, as repository paths it may mean ([] for other files). */
function importsOf(file, text) {
  const dir = path.posix.dirname(slash(file));
  const out = [];
  if (JS.test(file)) {
    const re = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g;
    for (const m of text.matchAll(re)) {
      const base = path.posix.normalize(path.posix.join(dir, m[1]));
      for (const e of EXTS) out.push(base + e);
      // A .js written in a TypeScript import may name the .ts file.
      if (/\.js$/i.test(base)) out.push(base.replace(/\.js$/i, '.ts'), base.replace(/\.js$/i, '.tsx'));
    }
  } else if (PY.test(file)) {
    for (const m of text.matchAll(/^\s*(?:from\s+([\w.]+)\s+import|import\s+([\w.]+))/gm)) {
      const mod = (m[1] || m[2]).replace(/^\.+/, '');
      if (!mod) continue;
      const rel = mod.replace(/\./g, '/');
      out.push(`${rel}.py`, `${rel}/__init__.py`, path.posix.join(dir, `${rel}.py`));
    }
  }
  return out;
}

const gitOut = (repo, args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });

/**
 * The tests a review runs here (item 4). `changed`: the changed file names; `all`: every file at NEW; `read(name)`: a
 * file's text at NEW. `level`: small (the tests of the touched files), medium (also every direct importer), full (today's
 * rules: the whole suite here, unless CI passed). `ci`: ciGreen's answer.
 * Returns { mode: 'ci'|'today'|'some'|'all'|'none', files: [], why: [], ci? }: 'ci' (small, medium) runs nothing CI ran
 * green on this commit; 'today' (full) is today's rule for a green CI.
 */
export function selectTests({ changed = [], all = [], read = () => '', level = 'full', ci = null } = {}) {
  // A full review keeps today's rules (full-pr-review.md, Tests the main session runs, item 2): with CI green on this
  // commit the full suite is not run again, and the changed files' tests, the CI-skipped tests that cover the change and
  // the proof tests still run.
  if (ci && ci.green && level === 'full') return { mode: 'today', files: [], why: [`CI passed on this commit: ${ci.line}`], ci };
  if (ci && ci.green) return { mode: 'ci', files: [], why: [`CI passed on this commit: ${ci.line}`], ci };
  if (level === 'full') return { mode: 'all', files: [], why: ['full level: today\'s rules, the whole suite runs here (CI did not pass on this commit)'] };
  const tests = all.map(slash).filter((f) => TEST_FILE.test(f));
  const picked = new Set();
  const why = [];
  const code = changed.map(slash).filter((f) => fileKind(f) !== 'doc' && fileKind(f) !== 'locale');
  for (const f of code) if (TEST_FILE.test(f) && all.map(slash).includes(f)) picked.add(f);
  let wantImporters = level === 'medium';
  const sources = code.filter((f) => !TEST_FILE.test(f));
  for (const src of sources) {
    const named = tests.filter((t) => stemOf(t) === stemOf(src));
    for (const t of named) picked.add(t);
    // Not sure which tests reach it: a small review runs more, the importers too.
    if (!named.length) wantImporters = true;
  }
  if (wantImporters && sources.length) {
    const unsure = sources.filter((s) => !JS.test(s) && !PY.test(s));
    if (unsure.length) return { mode: 'all', files: [], why: [`not sure which tests import ${unsure.join(', ')} (only JavaScript, TypeScript and Python imports are read); the whole suite runs`] };
    const wanted = new Set(sources);
    for (const t of tests) {
      if (picked.has(t)) continue;
      let text = '';
      try { text = read(t); } catch { text = ''; }
      if (importsOf(t, text).some((p) => wanted.has(p))) picked.add(t);
    }
    why.push('direct importers of the changed files are included');
  }
  const files = [...picked].sort();
  if (!files.length) {
    if (!sources.length) return { mode: 'none', files, why: ['no code file changed; no test reaches the change'] };
    return { mode: 'all', files, why: ['no test file was found for the changed files; not sure, the whole suite runs'] };
  }
  return { mode: 'some', files, why };
}

/**
 * Did the PR's own CI pass on exactly this commit (item 4)? `checkRuns`: GitHub's check runs of the commit; `statuses`:
 * its status contexts. Only the plain case passes: at least one check run, every one on `head`, completed with success,
 * and every status context success. Anything else (pending, skipped, neutral, failed, another commit) is not green.
 */
export function ciGreen({ head = '', checkRuns = [], statuses = [] } = {}) {
  const no = (why) => ({ green: false, why, line: `not used — ${why}`, runs: [] });
  if (!head) return no('the commit is not known');
  if (!checkRuns.length) return no('CI has no check run on this commit');
  for (const r of checkRuns) {
    if (r.head_sha && r.head_sha !== head) return no(`the check run "${r.name}" ran on another commit`);
    if (r.status !== 'completed') return no(`the check run "${r.name}" is ${r.status || 'not finished'}`);
    if (r.conclusion !== 'success') return no(`the check run "${r.name}" ended ${r.conclusion || 'with no result'}`);
  }
  for (const s of statuses) if (s.state !== 'success') return no(`the status "${s.context}" is ${s.state}`);
  const runs = checkRuns.map((r) => ({ name: r.name, url: r.html_url || r.details_url || '' }));
  const first = runs.find((r) => r.url) || runs[0];
  return { green: true, why: '', runs, line: `${runs.length} check run(s) passed on ${head.slice(0, 12)}, for example "${first.name}"${first.url ? ` (${first.url})` : ''}` };
}

/** CI's answer for a commit, from GitHub (gh api, every page) or a saved file ({ check_runs, statuses }). */
export function readCi({ head, ciJson = '', gh = '' } = {}) {
  if (ciJson) {
    const d = JSON.parse(fs.readFileSync(ciJson, 'utf8'));
    return ciGreen({ head, checkRuns: d.check_runs || [], statuses: d.statuses || [] });
  }
  if (!gh) return ciGreen({ head });
  const page = (url) => {
    const r = spawnSync('gh', ['api', url], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0) throw new Error(`gh api ${url} failed`);
    return JSON.parse(r.stdout);
  };
  try {
    const runs = [];
    for (let n = 1; n < 50; n++) {
      const d = page(`repos/${gh}/commits/${head}/check-runs?per_page=100&page=${n}`);
      runs.push(...(d.check_runs || []));
      if ((d.check_runs || []).length < 100) break;
    }
    const st = page(`repos/${gh}/commits/${head}/status?per_page=100`);
    return ciGreen({ head, checkRuns: runs, statuses: st.statuses || [] });
  } catch (e) { return { green: false, why: e.message, line: `not used — ${e.message}`, runs: [] }; }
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
 * `ci`: a ciGreen answer (default: not used). Returns { level, plan, tests, place, lines }.
 */
export async function planReview({ repo, from, at, ci = null, env = process.env, probe, notes = '' } = {}) {
  const level = levelOf(repo, from, at);
  const plan = PLANS[level.level];
  let all = [], changed = [];
  try { all = gitOut(repo, ['ls-tree', '-r', '--name-only', at]).split(/\r?\n/).filter(Boolean); } catch { all = []; }
  try { changed = gitOut(repo, ['diff', '--name-only', '--no-renames', from, at]).split(/\r?\n/).filter(Boolean); } catch { changed = []; }
  const tests = selectTests({ changed, all, level: level.level, ci, read: (f) => gitOut(repo, ['show', `${at}:${f}`]) });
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
    const file = path.join(notes, PLAN_FILE);
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify({ version: 1, from, at, level: level.level, why: level.why, plainWhy: level.plainWhy, reviewers: plan.reviewers, tests: { mode: tests.mode, files: tests.files, ci: tests.ci ? tests.ci.line : '' }, place: { where: place.where, host: place.host || '' }, lines }, null, 2) + '\n');
    fs.renameSync(temp, file);
  }
  return { level, plan, tests, place, lines };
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

export const USAGE = 'usage: review-level.mjs level --repo <worktree> --from <OLD> --at <NEW> [--json]\n       review-level.mjs plan --repo <worktree> --from <OLD> --at <NEW> [--notes <dir>] [--ci-json <file> | --gh <owner/repo>]';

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
      const repo = path.resolve(o.repo);
      let head = o.at;
      try { head = gitOut(repo, ['rev-parse', o.at]).trim(); } catch { /* the name as given */ }
      const ci = o['ci-json'] || o.gh ? readCi({ head, ciJson: o['ci-json'] || '', gh: o.gh || '' }) : null;
      const r = await planReview({ repo, from: o.from, at: o.at, ci, notes: o.notes ? path.resolve(o.notes) : '' });
      process.stdout.write(r.lines.join('\n') + '\n');
    }
  }
}
