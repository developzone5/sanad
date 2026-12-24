#!/usr/bin/env node
// stack.mjs — read a repository's stack from its own project files, once, and remember it.
//
// Sanad covers several stacks (.NET, React, Next.js; MySQL, SQL Server, PostgreSQL), and no
// rule names a version: versions come from the repository, never from memory. This reads the
// project files (.csproj, Directory.Packages.props, package.json, docker compose files,
// prisma/schema.prisma) and prints one stack line, e.g. ".NET 9 · EF Core 9 · MySQL 8.4 ·
// React 19 + Vite 7 · tests: xUnit, Vitest". The result is saved per repository and read again
// only when one of those files changes (their git blob ids or their uncommitted edits).
//
// 2026-12-11 (owner: "On the first task in a repo say whether its stack is proven or not"): a stack is proven when
// Sanad has playbooks for it (skills/braintrust/playbooks): the repository has .NET, React or Next.js, and every
// database found is MySQL, SQL Server, PostgreSQL or SQLite. `unproven` says what is not covered; the line stays as it
// was, and the plain output ends with " · proven" or " · not proven — …".
//
// 2026-12-12 (owner, PR 3 item 3: "expert guides by stack"): guidesFor(stack) names the exact playbook files of the
// stack and the seats it calls for, so a seat prompt names those files and never "the stack's playbooks". `--guides`
// prints them. An unproven stack gets no playbook, and the line says why.
//
// Usage: node stack.mjs --repo <path> [--json] [--fresh] [--guides]
// Exit 0 with the line (or JSON); 2 when the path is not a git repository.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `stack.mjs — read a repository's stack from its own project files, once, and remember it.
Usage: node stack.mjs --repo <path> [--json] [--fresh] [--guides]
  --fresh reads the files again; --guides prints the expert guides of the stack and the seats it calls for.
Exit 0 with the line (or JSON); 2 when the path is not a git repository.
Example: node {script} --repo /work/shop --guides`);

// The marker files of a language with no playbook are read too (review 2026-12-11, N8): a React page with a Python API
// is not a proven stack.
// 2026-12-11 (owner, PR 1 item 11, open item 6 of PR #108): one list of Python's marker files, read by this file and by
// project.mjs (its usual Python command): `api/setup.cfg` beside React was proven, because setup.cfg was in one list only.
export const PYTHON_MARKERS = ['pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt', 'Pipfile'];
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const PYTHON_NAMES = PYTHON_MARKERS.map(escape).join('|');
const LANGUAGE_FILES = [
  [new RegExp(`(?:^|/)(?:${PYTHON_NAMES})$`, 'i'), 'Python'], [/(?:^|\/)go\.mod$/i, 'Go'], [/(?:^|\/)Cargo\.toml$/i, 'Rust'],
  [/(?:^|\/)(?:pom\.xml|build\.gradle(?:\.kts)?)$/i, 'Java'], [/(?:^|\/)composer\.json$/i, 'PHP'], [/(?:^|\/)Gemfile$/i, 'Ruby'],
  [/(?:^|\/)mix\.exs$/i, 'Elixir'], [/(?:^|\/)Package\.swift$/i, 'Swift'],
];
// 2026-12-11 (owner, PR 1 item 11, open item 13 of PR #108): a marker file in a folder of docs, examples or CI set-up is
// not the project's own code (a docs site's requirements.txt): it does not make the stack unproven.
const NOT_CODE = /(?:^|\/)(?:docs|doc|examples|samples|\.github|website)\//i;
export const STACK_FILE = new RegExp(`(?:^|/)(?:[^/]+\\.csproj|Directory\\.Packages\\.props|package\\.json|(?:docker-)?compose(?:\\.[^/]+)?\\.ya?ml|schema\\.prisma|${PYTHON_NAMES}|go\\.mod|Cargo\\.toml|pom\\.xml|build\\.gradle(?:\\.kts)?|composer\\.json|Gemfile|mix\\.exs|Package\\.swift)$`, 'i');
const SKIP = /(?:^|\/)(?:node_modules|\.claude|\.agents|\.codex|vendor|dist|build|bin|obj)\//i;

export function cacheDir() { return process.env.SANAD_STATE_DIR ? path.join(process.env.SANAD_STATE_DIR, 'stack') : path.join(os.homedir(), '.claude', 'state', 'stack'); }

function git(repo, args) {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024, timeout: 15000 });
}

const major = v => { const m = /(\d+)(?:\.(\d+))?/.exec(String(v || '')); return m ? m[1] : ''; };
const majorMinor = v => { const m = /(\d+)\.(\d+)/.exec(String(v || '')); return m ? m[1] + '.' + m[2] : major(v); };

// The database a package, an image or a prisma provider names.
const DB_PACKAGES = [
  [/^Pomelo\.EntityFrameworkCore\.MySql$|^MySql\.EntityFrameworkCore$|^MySqlConnector$|^mysql2?$/i, 'MySQL'],
  [/^Microsoft\.EntityFrameworkCore\.SqlServer$|^Microsoft\.Data\.SqlClient$|^mssql$|^tedious$/i, 'SQL Server'],
  [/^Npgsql(?:\.EntityFrameworkCore\.PostgreSQL)?$|^pg$|^postgres$/i, 'PostgreSQL'],
  [/^Microsoft\.EntityFrameworkCore\.Sqlite$|^better-sqlite3$|^sqlite3$/i, 'SQLite'],
];
const DB_IMAGES = [
  [/^(?:mysql|mariadb)(?::|$)/i, 'MySQL'], [/mssql\/server(?::|$)|azure-sql-edge/i, 'SQL Server'],
  [/^(?:postgres|postgis\/postgis|bitnami\/postgresql)(?::|$)/i, 'PostgreSQL'],
];
const PRISMA = { mysql: 'MySQL', sqlserver: 'SQL Server', postgresql: 'PostgreSQL', sqlite: 'SQLite', cockroachdb: 'PostgreSQL' };
// Databases with no playbook: found only to say the stack is not proven; the line does not name them (it stays as it was).
const OTHER_DB_PACKAGES = [
  [/^MongoDB\.Driver$|^MongoDB\.EntityFrameworkCore$|^mongodb$|^mongoose$/i, 'MongoDB'],
  [/^Oracle\.EntityFrameworkCore$|^Oracle\.ManagedDataAccess(?:\.Core)?$|^oracledb$/i, 'Oracle'],
  [/^Microsoft\.EntityFrameworkCore\.Cosmos$|^Microsoft\.Azure\.Cosmos$|^@azure\/cosmos$/i, 'Cosmos DB'],
];
const OTHER_DB_IMAGES = [[/^(?:mongo|bitnami\/mongodb)(?::|$)/i, 'MongoDB'], [/oracle\.com\/database\/|^gvenzl\/oracle-/i, 'Oracle']];
const OTHER_PRISMA = { mongodb: 'MongoDB' };
const TEST_PACKAGES = [[/^xunit$/i, 'xUnit'], [/^NUnit$/i, 'NUnit'], [/^MSTest\.TestFramework$|^MSTest$/i, 'MSTest'], [/^vitest$/, 'Vitest'], [/^jest$/, 'Jest'], [/^@playwright\/test$/, 'Playwright'], [/^cypress$/, 'Cypress']];

export function parse(files) {
  const out = { dotnet: [], ef: '', databases: new Map(), otherDbs: new Set(), languages: new Map(), frontends: [], orms: new Set(), tests: new Set() };
  const central = new Map();
  for (const [name, text] of files) if (/Directory\.Packages\.props$/i.test(name)) {
    for (const m of text.matchAll(/<PackageVersion\s+Include="([^"]+)"\s+Version="([^"]+)"/gi)) central.set(m[1].toLowerCase(), m[2]);
  }
  const dbAdd = (db, version) => { if (!out.databases.has(db) || (!out.databases.get(db) && version)) out.databases.set(db, version || ''); };
  for (const [name, text] of files) {
    const language = LANGUAGE_FILES.find(([re]) => re.test(name));
    if (language) { if (!NOT_CODE.test(name) && !out.languages.has(language[1])) out.languages.set(language[1], name); continue; }
    if (/\.csproj$/i.test(name)) {
      for (const m of text.matchAll(/<TargetFrameworks?>([^<]+)<\/TargetFrameworks?>/gi)) {
        for (const tfm of m[1].split(';')) { const v = /^net(\d+)\.\d+/i.exec(tfm.trim()); if (v && Number(v[1]) >= 5) out.dotnet.push(Number(v[1])); }
      }
      for (const m of text.matchAll(/<PackageReference\s+Include="([^"]+)"(?:\s+Version="([^"]+)")?[^>]*?(?:\/>|>([\s\S]*?)<\/PackageReference>)/gi)) {
        const pkg = m[1]; const version = m[2] || (/<Version>([^<]+)<\/Version>/i.exec(m[3] || '') || [])[1] || central.get(pkg.toLowerCase()) || '';
        // EF Core itself, or a provider package that brings it (Pomelo, Npgsql, SqlServer, Sqlite).
        if (/(?:^|\.)EntityFrameworkCore(?:\.|$)/i.test(pkg) && !out.ef && major(version)) out.ef = major(version);
        // 2026-12-12 (Codex review PR 111 F26): EF Core is database access whether or not its version can be read here
        // (Version="$(EfVersion)", a property of another file): it is kept, and named with no version when none is read.
        if (/(?:^|\.)EntityFrameworkCore(?:\.|$)/i.test(pkg)) out.efSeen = true;
        if (/^Dapper$/i.test(pkg)) out.orms.add('Dapper');
        for (const [re, db] of DB_PACKAGES) if (re.test(pkg)) dbAdd(db, '');
        for (const [re, db] of OTHER_DB_PACKAGES) if (re.test(pkg)) out.otherDbs.add(db);
        for (const [re, t] of TEST_PACKAGES) if (re.test(pkg)) out.tests.add(t);
      }
    } else if (/package\.json$/i.test(name)) {
      let pkg; try { pkg = JSON.parse(text); } catch { continue; }
      const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      if (deps.next) out.frontends.push({ name: 'Next.js', version: major(deps.next), react: major(deps.react) });
      else if (deps.react) out.frontends.push({ name: 'React', version: major(deps.react), build: deps.vite ? 'Vite ' + major(deps.vite) : '' });
      if (deps.prisma || deps['@prisma/client']) out.orms.add('Prisma');
      if (deps['drizzle-orm']) out.orms.add('Drizzle');
      if (deps.typeorm) out.orms.add('TypeORM');
      for (const dep of Object.keys(deps)) {
        for (const [re, db] of DB_PACKAGES) if (re.test(dep)) dbAdd(db, '');
        for (const [re, db] of OTHER_DB_PACKAGES) if (re.test(dep)) out.otherDbs.add(db);
        for (const [re, t] of TEST_PACKAGES) if (re.test(dep)) out.tests.add(t);
      }
    } else if (/schema\.prisma$/i.test(name)) {
      const p = /provider\s*=\s*"(\w+)"/.exec(text.slice(text.search(/datasource\s+\w+\s*\{/) >= 0 ? text.search(/datasource\s+\w+\s*\{/) : 0));
      if (p && PRISMA[p[1]]) dbAdd(PRISMA[p[1]], '');
      else if (p && OTHER_PRISMA[p[1]]) out.otherDbs.add(OTHER_PRISMA[p[1]]);
    } else {
      for (const m of text.matchAll(/^\s*image:\s*["']?([^\s"'#]+)/gim)) {
        const image = m[1].replace(/^docker\.io\/(?:library\/)?/i, '');
        for (const [re, db] of DB_IMAGES) if (re.test(image)) {
          const tag = image.split(':')[1] || '';
          dbAdd(db, /^\d/.test(tag) ? (db === 'SQL Server' ? major(tag) : majorMinor(tag)) : '');
        }
        for (const [re, db] of OTHER_DB_IMAGES) if (re.test(image)) out.otherDbs.add(db);
      }
    }
  }
  if (out.efSeen && !out.ef) out.orms.add('EF Core');
  const parts = [];
  if (out.dotnet.length) parts.push('.NET ' + Math.max(...out.dotnet));
  if (out.ef) parts.push('EF Core ' + out.ef);
  for (const orm of out.orms) parts.push(orm);
  for (const [db, v] of out.databases) parts.push(db + (v ? ' ' + v : ''));
  const seen = new Set();
  for (const f of out.frontends) {
    const label = f.name === 'Next.js' ? 'Next.js ' + f.version + (f.react ? ' (React ' + f.react + ')' : '') : 'React ' + f.version + (f.build ? ' + ' + f.build : '');
    if (!seen.has(label)) { seen.add(label); parts.push(label); }
  }
  if (out.tests.size) parts.push('tests: ' + [...out.tests].join(', '));
  // Proven: an app part with a playbook (.NET, React, Next.js), and no database without one. The known databases above
  // (MySQL, SQL Server, PostgreSQL, SQLite) are the only ones `databases` holds.
  const unproven = [];
  if (!out.dotnet.length && !out.frontends.length) unproven.push('no .NET, React or Next.js project found');
  for (const db of out.otherDbs) unproven.push('database: ' + db);
  for (const [lang, file] of out.languages) unproven.push(`language: ${lang} (${file})`);
  return {
    line: parts.join(' · ') || 'no known stack files',
    backend: out.dotnet.length ? { name: '.NET', version: String(Math.max(...out.dotnet)), ef: out.ef } : null,
    databases: [...out.databases.keys()],
    frontends: [...new Set(out.frontends.map(f => f.name))],
    orms: [...out.orms], tests: [...out.tests],
    proven: unproven.length === 0, unproven,
  };
}

/** The plain CLI line: the stack line and whether Sanad has playbooks for it. */
export function stackText(stack) {
  return 'Stack: ' + stack.line + (stack.proven ? ' · proven' : ' · not proven — the first task finds and tries the test and build commands');
}

// The braintrust playbooks of this plugin, from this file's own place (as review-brief.mjs finds its BRAINTRUST folder).
export const PLAYBOOK_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'braintrust', 'playbooks').replace(/\\/g, '/');
// The playbook of each database that has one. SQLite is proven but has no playbook of its own.
const DB_PLAYBOOKS = { 'MySQL': 'mysql.md', 'SQL Server': 'sqlserver.md', 'PostgreSQL': 'postgresql.md' };

/**
 * The expert guides of a stack (readStack's or parse's result): `playbooks` (absolute paths, forward slashes),
 * `seats` ({ database, clientState }: the stack-driven seats) and one plain `line`.
 * dotnet.md for .NET; react.md for React or Next.js; nextjs.md for Next.js; one playbook per database found.
 * The database seat sits when the stack has a database or an ORM (EF Core counts); client state with React or Next.js.
 * An unproven stack gets no playbook at all: its rules would only cover a part of the code.
 */
export function guidesFor(stack, { dir = PLAYBOOK_DIR } = {}) {
  const s = stack && typeof stack === 'object' ? stack : null;
  const list = (v) => (Array.isArray(v) ? v : []);
  const frontends = list(s && s.frontends), databases = list(s && s.databases), orms = list(s && s.orms);
  const otherDb = list(s && s.unproven).some(u => /^database: /.test(String(u)));
  const seats = {
    database: databases.length > 0 || orms.length > 0 || Boolean(s && s.backend && s.backend.ef) || otherDb,
    clientState: frontends.includes('React') || frontends.includes('Next.js'),
  };
  const seatWords = [seats.database && 'database', seats.clientState && 'client state'].filter(Boolean);
  const seatPart = ' · seats: ' + (seatWords.length ? seatWords.join(', ') : 'no database or client-state seat');
  if (!s) return { playbooks: [], seats, line: 'Playbooks: none — the stack was not read' + seatPart };
  if (!s.proven) {
    const why = list(s.unproven).join('; ') || 'not proven';
    return { playbooks: [], seats, line: `Playbooks: none — the stack is not proven (${why}); the seats review from the code alone` + seatPart };
  }
  const names = [];
  if (s.backend && s.backend.name === '.NET') names.push('dotnet.md');
  if (seats.clientState) names.push('react.md');
  if (frontends.includes('Next.js')) names.push('nextjs.md');
  for (const db of databases) if (DB_PLAYBOOKS[db]) names.push(DB_PLAYBOOKS[db]);
  const base = String(dir).replace(/\\/g, '/').replace(/\/+$/, '');
  const playbooks = [...new Set(names)].map(n => base + '/' + n);
  return { playbooks, seats, line: 'Playbooks: ' + (playbooks.length ? playbooks.join(', ') : 'none') + seatPart };
}

function inputs(repo) {
  const tracked = git(repo, ['ls-files', '-s', '-z']).split('\0').filter(Boolean)
    .map(l => ({ id: l.split(/\s+/)[1], name: l.slice(l.indexOf('\t') + 1) })).filter(f => STACK_FILE.test(f.name) && !SKIP.test(f.name));
  const untracked = git(repo, ['ls-files', '-z', '--others', '--exclude-standard']).split('\0').filter(n => n && STACK_FILE.test(n) && !SKIP.test(n));
  const dirty = new Set(git(repo, ['diff', '--name-only', '-z', 'HEAD']).split('\0').filter(Boolean));
  return { names: [...tracked.map(f => f.name), ...untracked], key: crypto.createHash('sha1').update(JSON.stringify([tracked, untracked, [...dirty].filter(n => STACK_FILE.test(n)).map(n => {
    try { return [n, crypto.createHash('sha1').update(fs.readFileSync(path.join(repo, n))).digest('hex')]; } catch { return [n, 'gone']; }
  })])).digest('hex') };
}

// The saved result's shape. 2 (2026-12-11): `proven` and `unproven`; a result saved before them is read again, never reused.
// 3 (2026-12-11, N8): the marker files of other languages count; a result saved without them is read again.
// 4 (2026-12-11, PR 1 item 11): setup.cfg and Pipfile are Python markers, and markers under docs or examples do not count.
// 5 (2026-12-12, Codex review PR 111 F26): EF Core with no readable version counts; a result saved before is read again.
const CACHE_VERSION = 5;

// The stack of a repository; reuses the saved result while its stack files are unchanged.
export function readStack(repoPath, { fresh = false } = {}) {
  const repo = path.resolve(git(path.resolve(repoPath), ['rev-parse', '--show-toplevel']).trim());
  const { names, key } = inputs(repo);
  const file = path.join(cacheDir(), crypto.createHash('sha1').update(repo.toLowerCase()).digest('hex').slice(0, 16) + '.json');
  if (!fresh) {
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (saved.version === CACHE_VERSION && saved.key === key && saved.stack && typeof saved.stack.proven === 'boolean') return { ...saved.stack, cached: true };
    } catch { /* first read or changed */ }
  }
  const files = names.map(n => { try { return [n, fs.readFileSync(path.join(repo, n), 'utf8')]; } catch { return null; } }).filter(Boolean);
  const stack = parse(files);
  try { fs.mkdirSync(cacheDir(), { recursive: true }); fs.writeFileSync(file, JSON.stringify({ version: CACHE_VERSION, repo, key, stack })); } catch { /* the line still prints */ }
  return { ...stack, cached: false };
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const at = argv.indexOf('--repo');
  try {
    if (at < 0 || !argv[at + 1]) throw new Error('--repo is required.');
    const stack = readStack(argv[at + 1], { fresh: argv.includes('--fresh') });
    const json = argv.includes('--json');
    if (argv.includes('--guides')) { const g = guidesFor(stack); process.stdout.write((json ? JSON.stringify(g) : g.line) + '\n'); }
    else process.stdout.write((json ? JSON.stringify(stack) : stackText(stack)) + '\n');
  } catch (error) {
    process.stderr.write('STACK: ' + String(error.message).split('\n')[0] + '\nUsage: node stack.mjs --repo <path> [--json] [--fresh] [--guides]\n');
    process.exitCode = 2;
  }
}
