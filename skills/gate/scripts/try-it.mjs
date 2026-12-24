#!/usr/bin/env node
// try-it.mjs — before the push question, a way for the owner to try the change himself.
//
// 2026-12-15 (owner, 1.5.0 item 11): "Before asking for the push, for any change whose behaviour can be tried, Sanad stops
// and gives the owner a way to try it. The way in, in order: first the API's own docs page such as Swagger, switched on by a
// local-only setting when it is off; else the project's frontend; else ready requests. It also gives a test account, short
// steps, and what the owner should see. No repository code is changed for this. What it finds is saved once per
// repository, outside the repository."
//   `find` looks for the way in, plain cases only (exact file names, exact package entries); anything else is "not sure"
//   and falls to the next way in. No free wording is read. What it finds is saved in Sanad's state folder
//   (<state>/try-it/<repository folder name>-<12 hex of its common git folder>.json, the key browser-check.mjs uses for its
//   accounts record: one per repository, shared by its work trees), and reused next time; `--refresh` finds again.
//   A docs page that is off outside Development is switched on by a setting for the local run only (an environment
//   variable on the start command): no repository file is written or changed, by `find` or by `plan`.
// 2026-12-15 (owner, 1.5.0 item 12): "Sanad tries the exact path itself, in a browser, before giving it."
// 2026-12-16 (owner, PR 113 family 36, round 3): made simple, in two steps. First Sanad's try: `plan` is given only when
// browser-check.mjs's own receipt counts (browser-check sanadTry: the plan file it ran is unchanged, the same code, every
// step signed in, saw what it looked for and passed); no address or account is matched here. Else: "Sanad's try is not
// recorded; run it again", exit 1. Then the owner's own try: `tried` records only his own typed result (his whole newest
// typed message, notes.mjs lastReply), word for word, as human-provided.
//   A project with no page at all (the ready-requests way) has nothing to open in a browser; its plan says so.
// 2026-12-17 (Codex round 4, PR 113 items 11-13): Sanad's receipt holds the sha of the steps file too, so the steps given
// are the ones Sanad tried; each plan given is saved (GIVEN: its line, the code's tree, the receipt), and only the owner's
// reply after the newest one, for this code, counts; the ready-requests way needs no receipt for his result.
// 2026-12-15 (owner, 1.5.0 item 13): "The steps end with the action a real user takes, for example signing in as the new
// account, not with a look at an admin screen." The steps file holds that action in its own required field, `userStep`,
// printed last; a plan without it is refused.
//
// The steps file, written by the builder (in the task's notes folder):
//   { "way": "<optional: a path, or an address on the way in found>", "steps": ["<short step>", ...],
//     "userStep": "<the action a real user takes, e.g. sign in as the new account>", "see": "<what the owner should see>",
//     "requests": [["curl", "-s", "<address>", ...], ...] }   (requests: the ready-requests way only; one list of words each)
//
// Usage: node try-it.mjs find --repo <repo> [--refresh]
//        node try-it.mjs plan --repo <repo> --notes <dir> --account "<test account: user name, never a password>" --steps-file <json>
//        node try-it.mjs plan --nothing "<reason: a text-only change, no runnable surface>" [--repo <repo> --notes <dir>]
//   `plan` prints the open points instead, exit 1, while a review or the promise check fails on the final code (1.6.3 item 1).
//        node try-it.mjs tried --repo <repo> --notes <dir> --words "<the owner's result, as he typed it>"
// Exit 0: found / printed / recorded. 1: not recorded (the line says why). 2: usage error.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { siteKey, insideRepo, sanadTry } from './browser-check.mjs';
import { workTreeId } from './kept.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `try-it.mjs — before the push question, a way for the owner to try the change himself.
Usage: node try-it.mjs find --repo <repo> [--refresh]
       node try-it.mjs plan --repo <repo> --notes <dir> --account "<test account: user name, never a password>" --steps-file <json>
       node try-it.mjs plan --nothing "<reason: a text-only change, no runnable surface>" [--repo <repo> --notes <dir>]
       node try-it.mjs tried --repo <repo> --notes <dir> --words "<the owner's result, as he typed it>"
plan prints the open points instead (exit 1) while a review or the promise check fails on the final code.
Exit 0: found / printed / recorded. 1: not recorded (the line says why). 2: usage error.
Example: node {script} find --repo /work/shop`);

export const VERSION = 1;
class UsageError extends Error {}
const usage = (m) => new UsageError(m);
const slash = (p) => String(p).replace(/\\/g, '/');
// One shell word for Git Bash: plain, or single-quoted so bash reads it as it is (no ~, $, quote or glob is acted on).
const quote = (v) => (/^[A-Za-z0-9_\/.:=,@%+-]+$/.test(v) ? v : `'${v.replace(/'/g, `'\\''`)}'`);
const word = (p) => quote(slash(p));
export const TRIED = 'try-it-tried.json';
export const GIVEN = 'try-it-plan.json';
const sha = (s) => createHash('sha256').update(s).digest('hex');

const stateDir = (env) => env.SANAD_STATE_DIR || path.join(os.homedir(), '.claude', 'state');
const git = (cwd, args) => { try { return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024, timeout: 30000 }); } catch { return null; } };
const topOf = (repo) => { const t = git(path.resolve(repo), ['rev-parse', '--show-toplevel']); return path.resolve(t ? t.trim() : repo); };
/** The saved way in of a repository: one file per repository in the state folder, never inside the repository. */
export const wayFile = (repo, env = process.env) => path.join(stateDir(env), 'try-it', `${siteKey(repo)}.json`);
// One ready-requests script per task (its notes folder): two tasks of one repository never replace each other's.
export const requestsFile = (repo, env = process.env, notes = '') => path.join(stateDir(env), 'try-it', `${siteKey(repo)}${notes ? `-${sha(slash(path.resolve(notes))).slice(0, 12)}` : ''}.requests.sh`);
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
// A record that is kept: { missing } only for "no such file"; any other read, UTF-8 or JSON error is { why }, never "empty"
// (a byte that is not UTF-8 would be saved back as U+FFFD, changing an earlier result).
const readSaved = (file) => {
  let raw;
  try { raw = fs.readFileSync(file); } catch (e) { return e && e.code === 'ENOENT' ? { missing: true } : { why: (e && e.code) || 'unreadable' }; }
  try { raw = new TextDecoder('utf-8', { fatal: true }).decode(raw); } catch { return { why: 'not valid UTF-8' }; }
  try { return { value: JSON.parse(raw) }; } catch { return { why: 'not valid JSON' }; }
};
function writeFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, text);
  fs.renameSync(temp, file);
}
// A file Sanad writes for this tool, refused when it would lie inside the repository (state folder or notes folder set
// inside it): Sanad never adds its files to a project.
function outside(file, repo, what) {
  const inside = insideRepo(file, repo);
  if (inside) throw usage(`${what} ${slash(file)} would be inside the repository ${slash(inside)}: Sanad never adds its files there`);
  return file;
}

// ---- the files looked at ---------------------------------------------------------------------------------------

const SKIP = new Set(['.git', 'node_modules', 'bin', 'obj', 'dist', 'build', 'target', '.venv', 'venv', '__pycache__', '.next', 'out', 'coverage', 'vendor', '.vs', '.idea']);
const MAX_DEPTH = 5;   // path parts: the top folder's files and four folders below it
const MAX_BYTES = 2 * 1024 * 1024;
/** The repository's files, relative with "/": git's tracked and untracked files (its ignore rules kept), or a walk
 *  outside git; deep folders and build or package folders are left out. */
export function listFiles(top) {
  const keep = (f) => { const parts = f.split('/'); return parts.length <= MAX_DEPTH && !parts.some((s) => SKIP.has(s)); };
  const listed = git(top, ['ls-files', '-co', '--exclude-standard', '-z']);
  if (listed !== null) return listed.split('\0').filter(Boolean).map(slash).filter(keep).sort();
  const out = [];
  const walk = (dir, rel, depth) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (SKIP.has(e.name)) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory() && depth + 1 < MAX_DEPTH) walk(path.join(dir, e.name), r, depth + 1);
      else if (e.isFile()) out.push(r);
    }
  };
  walk(top, '', 0);
  return out.sort();
}
const read = (top, rel) => { try { const f = path.join(top, rel); return fs.statSync(f).size > MAX_BYTES ? '' : fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const json = (text) => { try { return JSON.parse(text); } catch { return null; } };
const base = (f) => f.split('/').pop();
const dirOf = (f) => path.posix.dirname(f);
const inDir = (dir, name) => (dir === '.' ? name : `${dir}/${name}`);
const under = (dir, f) => dir === '.' || f.startsWith(`${dir}/`);
const LOCAL = /^https?:\/\/(?:localhost|127\.0\.0\.1):\d{2,5}$/i;

// ---- way 1: the API's own docs page ----------------------------------------------------------------------------

// ASP.NET: a PackageReference of Swashbuckle or NSwag in a .csproj; the address from its own launch profile.
const ASPNET_DOCS = /<PackageReference\s+Include\s*=\s*"(Swashbuckle\.AspNetCore(?:\.SwaggerUI)?|NSwag\.AspNetCore)"/i;
function aspnetDocs(top, files) {
  const hits = [];
  for (const f of files.filter((x) => /\.csproj$/i.test(x))) { const m = ASPNET_DOCS.exec(read(top, f)); if (m) hits.push({ f, pkg: m[1] }); }
  if (!hits.length) return null;
  if (hits.length > 1) return { unsure: `ASP.NET: ${hits.length} projects reference an API docs package (${hits.map((h) => h.f).join(', ')}): not sure which one is the API` };
  const { f, pkg } = hits[0];
  const dir = dirOf(f);
  const profiles = (json(read(top, inDir(dir, 'Properties/launchSettings.json'))) || {}).profiles;
  let url = '', devInProfile = false;
  for (const pr of profiles && typeof profiles === 'object' ? Object.values(profiles) : []) {
    if (!pr || pr.commandName !== 'Project' || typeof pr.applicationUrl !== 'string') continue;
    const urls = pr.applicationUrl.split(';').map((s) => s.trim().replace(/\/+$/, ''));
    url = urls.find((u) => /^http:/i.test(u) && LOCAL.test(u)) || urls.find((u) => LOCAL.test(u)) || '';
    if (!url) continue;
    devInProfile = Boolean(pr.environmentVariables && pr.environmentVariables.ASPNETCORE_ENVIRONMENT === 'Development');
    break;
  }
  // Switched off outside Development: the template's `if (app.Environment.IsDevelopment())` around the docs calls, in
  // Program.cs or Startup.cs of that project. Not found: not sure, and the switch is named for the case it is off.
  const code = ['Program.cs', 'Startup.cs'].map((n) => read(top, inDir(dir, n))).join('\n');
  const usesDocs = /\bUse(?:Swagger(?:UI|Ui|Ui3)?|OpenApi)\s*\(/.test(code);
  const devOnly = usesDocs && /\.IsDevelopment\s*\(\s*\)/.test(code);
  const needSwitch = !devInProfile && (!usesDocs || devOnly);
  const sw = 'ASPNETCORE_ENVIRONMENT=Development';
  return { way: {
    kind: 'docs', tech: `ASP.NET, ${pkg}`, url: `${url || 'http://localhost:5000'}/swagger`,
    start: `${needSwitch ? `${sw} ` : ''}dotnet run --project ${word(f)}`,
    switchOn: needSwitch ? `${sw} on the start command (for this local run only; no repository file changes)${devOnly ? ': the docs page is on in Development only' : ': if the docs page does not open'}` : '',
    note: [url ? '' : 'no local address in Properties/launchSettings.json: the address is the one the app prints when it starts (default http://localhost:5000)',
      devInProfile ? 'its launch profile already runs it in Development, so the docs page is on' : ''].filter(Boolean).join('; '),
  } };
}

// FastAPI: an exact "fastapi" entry in requirements.txt or pyproject.toml; its docs page is /docs unless the code turns
// it off (docs_url=None or openapi_url=None: no local-only switch, so not sure).
const FASTAPI_REQ = /^\s*fastapi(?:\[[^\]]*\])?(?=\s*(?:[=<>~!;#]|$))/im;
const FASTAPI_PYPROJECT = /^\s*(?:["']fastapi(?:\[[^\]]*\])?\s*(?:[=<>~!;][^"']*)?["']\s*,?|fastapi\s*=.*)\s*$/im;
function fastapiDocs(top, files) {
  const deps = files.filter((f) => (base(f) === 'requirements.txt' && FASTAPI_REQ.test(read(top, f))) || (base(f) === 'pyproject.toml' && FASTAPI_PYPROJECT.test(read(top, f))));
  if (!deps.length) return null;
  const off = files.filter((f) => /\.py$/.test(f) && /\b(?:docs_url|openapi_url)\s*=\s*None\b/.test(read(top, f)));
  if (off.length) return { unsure: `FastAPI: ${off.join(', ')} sets docs_url or openapi_url to None: the docs page is off in the code, with no local-only switch` };
  return { way: { kind: 'docs', tech: 'FastAPI', url: 'http://127.0.0.1:8000/docs', start: '', switchOn: '',
    note: 'start the app as you do; the address is uvicorn\'s default (it prints its own when it starts)' } };
}

// Spring: a springdoc UI starter in pom.xml or build.gradle(.kts); switched off by an exact
// springdoc.<swagger-ui|api-docs>.enabled=false line in application.properties, switched on for the local run by the
// environment variables Spring reads before that file.
const SPRINGDOC_UI = 'springdoc-openapi-(?:starter-webmvc-ui|starter-webflux-ui|ui|webflux-ui)';
const SPRINGDOC_POM = new RegExp(`<artifactId>\\s*${SPRINGDOC_UI}\\s*</artifactId>`);
const SPRINGDOC_GRADLE = new RegExp(`["']org\\.springdoc:${SPRINGDOC_UI}(?::[^"']*)?["']`);
function springDocs(top, files) {
  const hits = files.filter((f) => (base(f) === 'pom.xml' && SPRINGDOC_POM.test(read(top, f))) || (/^build\.gradle(?:\.kts)?$/.test(base(f)) && SPRINGDOC_GRADLE.test(read(top, f))));
  const dirs = [...new Set(hits.map(dirOf))];
  if (!dirs.length) return null;
  if (dirs.length > 1) return { unsure: `Spring: ${dirs.length} modules use springdoc (${dirs.join(', ')}): not sure which one is the API` };
  const dir = dirs[0];
  const props = read(top, inDir(dir, 'src/main/resources/application.properties'));
  const off = /^\s*springdoc\.(?:swagger-ui|api-docs)\.enabled\s*[=:]\s*false\s*$/m.test(props);
  const port = (/^\s*server\.port\s*[=:]\s*(\d{2,5})\s*$/m.exec(props) || [])[1];
  const maven = hits.some((f) => base(f) === 'pom.xml');
  const runner = maven ? (files.includes(inDir(dir, 'mvnw')) ? './mvnw spring-boot:run' : 'mvn spring-boot:run') : (files.includes(inDir(dir, 'gradlew')) ? './gradlew bootRun' : 'gradle bootRun');
  const sw = 'SPRINGDOC_APIDOCS_ENABLED=true SPRINGDOC_SWAGGERUI_ENABLED=true';
  return { way: { kind: 'docs', tech: 'Spring, springdoc', url: `http://localhost:${port || 8080}/swagger-ui/index.html`,
    start: `${dir === '.' ? '' : `cd ${word(dir)} && `}${off ? `${sw} ` : ''}${runner}`,
    switchOn: off ? `${sw} on the start command (for this local run only; no repository file changes): application.properties turns the docs page off` : '',
    note: port ? '' : 'no server.port in application.properties: the address is Spring\'s default port 8080 (the app prints its own when it starts)' } };
}

// Node: swagger-ui-express or @nestjs/swagger in package.json; the docs path and the port each from one exact literal in
// the code (SwaggerModule.setup('<path>', …), .use('<path>', swaggerUi.serve, …), .listen(<port>)); more than one or none:
// not sure.
const deps = (pkg) => ({ ...(pkg && typeof pkg.dependencies === 'object' ? pkg.dependencies : {}), ...(pkg && typeof pkg.devDependencies === 'object' ? pkg.devDependencies : {}) });
const SOURCE = /\.(?:[cm]?js|ts)$/;
const NOT_SOURCE = /(?:^|\/)(?:tests?|__tests__|spec)\/|\.(?:test|spec)\.[cm]?[jt]s$/;
const all = (re, text) => { const out = []; for (const m of text.matchAll(re)) out.push(m[1]); return out; };
function nodeDocs(top, files) {
  const hits = files.filter((f) => base(f) === 'package.json').map((f) => ({ f, pkg: json(read(top, f)) }))
    .filter(({ pkg }) => { const d = deps(pkg); return 'swagger-ui-express' in d || '@nestjs/swagger' in d; });
  if (!hits.length) return null;
  if (hits.length > 1) return { unsure: `Node: ${hits.length} packages use a docs package (${hits.map((h) => h.f).join(', ')}): not sure which one is the API` };
  const { f, pkg } = hits[0];
  const dir = dirOf(f);
  const nest = '@nestjs/swagger' in deps(pkg);
  const code = files.filter((x) => under(dir, x) && SOURCE.test(x) && !NOT_SOURCE.test(x)).map((x) => read(top, x)).join('\n');
  const paths = [...new Set(nest ? all(/SwaggerModule\.setup\(\s*['"`]\/?([^'"`]*)['"`]/g, code).map((p) => `/${p}`)
    : all(/\.use\(\s*['"`](\/[^'"`]*)['"`]\s*,\s*swaggerUi\.serve\b/g, code))];
  const ports = [...new Set(all(/\.listen\(\s*(?:process\.env\.PORT\s*(?:\|\||\?\?)\s*)?(\d{2,5})\s*[,)]/g, code))];
  const tech = nest ? 'NestJS, @nestjs/swagger' : 'Express, swagger-ui-express';
  if (paths.length !== 1) return { unsure: `${tech}: ${paths.length ? `${paths.length} docs paths` : 'no docs path'} found as one plain literal: not sure where the docs page is` };
  if (ports.length !== 1) return { unsure: `${tech}: ${ports.length ? `${ports.length} ports` : 'no port'} found in a plain .listen(<port>): not sure of the address` };
  const scripts = pkg && typeof pkg.scripts === 'object' ? pkg.scripts : {};
  const script = ['start:dev', 'dev', 'start'].find((s) => typeof scripts[s] === 'string');
  return { way: { kind: 'docs', tech, url: `http://localhost:${ports[0]}${paths[0].replace(/\/+$/, '') || '/'}`,
    start: script ? `${dir === '.' ? '' : `cd ${word(dir)} && `}npm run ${script}` : '', switchOn: '', note: script ? '' : 'no start:dev, dev or start script: start the app as you do' } };
}

// ---- way 2: the project's frontend -----------------------------------------------------------------------------

const FRONTENDS = [
  { re: /^vite(?:\s+(?:dev|serve))?(?:\s|$)/, tech: 'Vite', port: 5173, config: /^vite\.config\.[cm]?[jt]s$/ },
  { re: /^next\s+dev(?:\s|$)/, tech: 'Next.js', port: 3000, config: null },
  { re: /^react-scripts\s+start(?:\s|$)/, tech: 'Create React App', port: 3000, config: /^\.env$/ },
  { re: /^ng\s+serve(?:\s|$)/, tech: 'Angular', port: 4200, config: /^angular\.json$/ },
];
function frontend(top, files) {
  const hits = [];
  for (const f of files.filter((x) => base(x) === 'package.json')) {
    const pkg = json(read(top, f));
    const scripts = pkg && typeof pkg.scripts === 'object' && pkg.scripts ? pkg.scripts : {};
    for (const name of ['dev', 'start']) {
      const cmd = typeof scripts[name] === 'string' ? scripts[name].trim() : '';
      const kind = FRONTENDS.find((k) => k.re.test(cmd));
      if (kind) { hits.push({ f, name, cmd, kind }); break; }
    }
  }
  if (!hits.length) return null;
  if (hits.length > 1) return { unsure: `frontend: ${hits.length} packages have a dev server (${hits.map((h) => h.f).join(', ')}): not sure which one to open` };
  const { f, name, cmd, kind } = hits[0];
  const dir = dirOf(f);
  const flag = (/(?:^|\s)(?:--port[=\s]|-p\s+)(\d{2,5})(?=\s|$)/.exec(cmd) || [])[1];
  // A port set in the framework's own config file is not read: the address is the default, and said so.
  const configPort = !flag && kind.config && files.some((x) => dirOf(x) === dir && kind.config.test(base(x)) && /\bPORT\b|\bport\b/.test(read(top, x)));
  const runner = files.includes(inDir(dir, 'pnpm-lock.yaml')) ? 'pnpm' : files.includes(inDir(dir, 'yarn.lock')) ? 'yarn' : 'npm run';
  return { way: { kind: 'frontend', tech: kind.tech, url: `http://localhost:${flag || kind.port}/`,
    start: `${dir === '.' ? '' : `cd ${word(dir)} && `}${runner} ${name}`, switchOn: '',
    note: configPort ? `a port may be set in ${kind.tech}'s own config: the dev server prints its address when it starts` : '' } };
}

// ---- find: the way in, in order --------------------------------------------------------------------------------

export const LABEL = { docs: 'the API\'s own docs page', frontend: 'the project\'s frontend', requests: 'ready requests' };
/** The way in of a repository, found now: { way, skipped } (skipped: why an earlier way was not used). */
export function detect(top) {
  const files = listFiles(top);
  const skipped = [];
  const take = (results) => {
    const ways = [];
    for (const r of results) { if (r && r.unsure) skipped.push(r.unsure); if (r && r.way) ways.push(r.way); }
    if (ways.length > 1) { skipped.push(`${ways.length} kinds of docs page found (${ways.map((w) => w.tech).join('; ')}): not sure which one is the API`); return null; }
    return ways[0] || null;
  };
  const docs = take([aspnetDocs, fastapiDocs, springDocs, nodeDocs].map((d) => d(top, files)));
  if (docs) return { way: docs, skipped };
  const front = take([frontend(top, files)]);
  if (front) return { way: front, skipped };
  return { way: { kind: 'requests', tech: '', url: '', start: '', switchOn: '', note: 'no API docs page and no frontend found for sure: the plan writes the ready requests to the state folder' }, skipped };
}
/** The saved way in of a repository, found and saved once outside the repository; `refresh` finds it again. */
export function find(repo, { refresh = false, env = process.env } = {}) {
  const top = topOf(repo);
  const file = outside(wayFile(top, env), top, 'the saved way in');
  const old = refresh ? null : readJson(file);
  if (old && old.version === VERSION && old.way && typeof old.way.kind === 'string') return { record: old, file, reused: true };
  const { way, skipped } = detect(top);
  const record = { version: VERSION, repo: slash(top), at: new Date().toISOString(), way, skipped };
  writeFile(file, JSON.stringify(record, null, 2) + '\n');
  return { record, file, reused: false };
}
function wayLines(way) {
  return [
    `TRY-IT WAY: ${LABEL[way.kind] || way.kind}${way.tech ? ` (${way.tech})` : ''} — ${way.url || 'no address'}`,
    ...(way.start ? [`  start: ${way.start}`] : []),
    ...(way.switchOn ? [`  switch on: ${way.switchOn}`] : []),
    ...(way.note ? [`  note: ${way.note}`] : []),
  ];
}

// ---- the plan ----------------------------------------------------------------------------------------------------

const norm = (s) => String(s).normalize('NFC').replace(/\s+/g, ' ').trim();
const text = (v) => typeof v === 'string' && Boolean(v.trim());
// 2026-12-16 (Codex review PR 113, family 36, F33, rounds 1-3): "curl x; rm -rf ~" passed as one line, and a quote reader
// was fooled (`curl $'a\'b'; echo x # '`). No shell text is read: a request is a list of words, "curl" first, and this
// tool quotes each word itself when it writes or prints it. A word holding ; | $( a backquote or a new line is refused.
// 2026-12-17 (Codex round 4): & is allowed (a URL ?a=1&b=2): the word is single-quoted, so bash reads it as it is.
const UNSAFE_WORD = /[;|`\r\n]|\$\(/;
/** The builder's steps file: { way, steps, userStep, see, requests }. userStep is required and is its own last step. */
export function readSteps(raw) {
  let s;
  try { s = JSON.parse(raw); } catch { throw usage('the steps file is not valid JSON'); }
  if (!s || typeof s !== 'object' || Array.isArray(s)) throw usage('the steps file is an object: {"way", "steps", "userStep", "see"}');
  const out = [];
  if (s.way !== undefined && !text(s.way)) out.push('way is a path or an address on the way in found');
  const steps = s.steps === undefined ? [] : s.steps;
  const stepsOk = Array.isArray(steps) && steps.every(text);
  if (!stepsOk) out.push('steps is a list of short steps (texts)');
  // 2026-12-15 (owner, 1.5.0 item 13): the last step is the action a real user takes, in its own field, never left out.
  if (s.userStep === undefined || s.userStep === null) out.push(stepsOk && steps.length ? 'userStep is missing: the last step is the action a real user takes (for example: sign in as the new account); give it as userStep, not as the last of steps' : 'userStep is missing: the action a real user takes (for example: sign in as the new account), printed last');
  else if (!text(s.userStep)) out.push('userStep is empty: it is the action a real user takes (for example: sign in as the new account)');
  else if (stepsOk && steps.some((x) => norm(x) === norm(s.userStep))) out.push('userStep repeats one of steps: it is the last step, given once, in userStep only');
  if (!text(s.see)) out.push('see is what the owner should see once the user step is done');
  if (s.requests !== undefined && !(Array.isArray(s.requests) && s.requests.length && s.requests.every((r) => Array.isArray(r) && r.length > 1 && r[0] === 'curl' && r.every((w) => typeof w === 'string')))) out.push('requests is a list of requests, each a list of words with "curl" first: [["curl", "-s", "<address>"], ...]');
  else if (s.requests !== undefined) s.requests.forEach((r, i) => { if (r.some((w) => UNSAFE_WORD.test(w))) out.push(`request ${i + 1} holds a word with ; | $( a backquote or a new line`); });
  if (out.length) throw usage(`the steps file: ${out.join('; ')}`);
  return { way: s.way === undefined ? '' : s.way.trim(), steps: steps.map((x) => x.trim()), userStep: s.userStep.trim(), see: s.see.trim(), requests: s.requests ? s.requests.map((r) => r.map(quote).join(' ')) : [] };
}
/** The address the owner opens: the way in found, or a page on it the steps file names. Another address would skip the
 *  order of the ways in, so it is refused. */
export function wayUrl(way, given) {
  if (!given) return way.url;
  if (way.kind === 'requests') {
    if (!/^https?:\/\/[^\s@]+$/.test(given)) throw usage('way, for ready requests, is the app\'s http(s) address');
    return given;
  }
  const origin = new URL(way.url).origin;
  if (given.startsWith('/')) return origin + given;
  let at = null;
  try { at = new URL(given); } catch { at = null; }
  if (!at || at.origin !== origin || /@/.test(given)) throw usage(`way is a page on the way in found (${origin}): ${LABEL[way.kind]} comes first in the order, and no other address is given to the owner`);
  return given;
}
const need = (o, keys, cmd) => { for (const k of keys) if (!text(o[k])) throw usage(`${cmd} needs --${k}`); };
export function plan(o, env = process.env) {
  if (o.nothing !== undefined) {
    if (!text(o.nothing)) throw usage('--nothing needs the reason: "<a text-only change, no runnable surface>"');
    if (o['steps-file'] !== undefined) throw usage('--nothing goes alone: a change with a way to try it gives --steps-file, not --nothing');
    return { code: 0, lines: [`nothing to try: ${norm(o.nothing)}`] };
  }
  if (o['steps-file'] === undefined) throw usage('plan needs --steps-file <json> (the way, steps, userStep, see), or --nothing "<reason>" for a change with nothing to try');
  need(o, ['repo', 'notes', 'steps-file', 'account'], 'plan');
  if (/[\u0000-\u001f\u007f-\u009f\p{Zl}\p{Zp}]/u.test(o.account)) throw usage('--account is one line: the test account\'s user name');
  const top = topOf(o.repo);
  const notes = outside(path.resolve(o.notes), top, 'the notes folder');
  const stepsFile = path.resolve(o['steps-file']);
  let raw;
  try { raw = fs.readFileSync(stepsFile, 'utf8'); } catch { throw usage(`no steps file at ${slash(stepsFile)}: write it ({"steps": [...], "userStep": "...", "see": "..."})`); }
  const s = readSteps(raw);
  const { record } = find(top, { env });
  const way = record.way;
  const url = wayUrl(way, s.way);
  const lines = [];
  const tree = workTreeId(top);
  let tried = '', sanad = null;
  if (way.kind === 'requests') {
    if (!s.requests.length) throw usage('the way in is ready requests (no API docs page and no frontend found): the steps file needs "requests": [["curl", ...], ...]');
  } else {
    // The steps given are the very text Sanad's receipt holds the sha of (read once, here).
    sanad = sanadTry(notes, tree, raw);
    if (sanad.why) return { code: 1, lines: [`Sanad's try is not recorded; run it again: node ${word(path.join(path.dirname(fileURLToPath(import.meta.url)), 'browser-check.mjs'))} run --notes ${word(notes)} --repo ${word(top)} --steps-file ${word(stepsFile)}`, `  why: ${sanad.why}`] };
  }
  // This plan as given: its line (new each time it is given), the code's tree and Sanad's receipt; `tried` reads it.
  const given = { tree, kind: way.kind, run: sanad ? runKey(sanad.run) : '', at: new Date().toISOString() };
  given.line = planLine(sha(JSON.stringify([given, sha(raw)])));
  if (way.kind === 'requests') {
    const file = outside(requestsFile(top, env, notes), top, 'the ready requests');
    writeFile(file, ['#!/usr/bin/env bash', '# Ready requests to try the change (written by try-it.mjs; outside the repository).', ...s.requests, ''].join('\n'));
    lines.push(`TRY IT: ${LABEL.requests}${url ? ` — ${url}` : ''}`, `  requests: ${slash(file)}`, ...s.requests.map((r) => `    ${r}`));
    tried = `  tried in a browser: no — this project has no page to open (no API docs page, no frontend); you try the requests (${given.line}) — Sanad records only your own typed result, as yours (human-provided)`;
  } else {
    lines.push(`TRY IT: ${LABEL[way.kind]}${way.tech ? ` (${way.tech})` : ''} — ${url}`);
    tried = `  tried in the browser: first by Sanad (${sanad.run.channel}, ${sanad.run.rows.length} step(s) passed, ${sanad.run.at}, ${given.line}); then by you, the owner — Sanad records only your own typed result, as yours (human-provided)`;
  }
  if (way.start) lines.push(`  start: ${way.start}`);
  if (way.switchOn) lines.push(`  switch on: ${way.switchOn}`);
  if (way.note) lines.push(`  note: ${way.note}`);
  lines.push(`  account: ${o.account}`);
  [...s.steps, s.userStep].forEach((x, i) => lines.push(`  ${i + 1}. ${norm(x)}`));
  lines.push(`  you should see: ${norm(s.see)}`, tried);
  // Every printed line: the plan counts as shown only in a message of Sanad that holds them all (notes.mjs lastReply).
  given.lines = lines;
  writeFile(path.join(notes, GIVEN), JSON.stringify(given, null, 2) + '\n');
  return { code: 0, lines };
}

// Family 36, rounds 3-4: the owner's own result of his browser check, recorded as human-provided only from Sanad's own
// reading of the session he answers in now (notes.mjs lastReply: one session, the one written last, of this repository,
// never a file named by the caller; typed messages only, never a dialog option or a tool result). His newest typed message
// counts when it came after the line naming the plan Sanad tried (planLine), with no unreadable line or question dialog
// after it and no host tag inside it, and the words given are it (spaces aside). The log's own text is saved, and each
// result is kept. Codex check f36c: an older Codex session, a cut last line, a dialog option, a tag inside, other words.
// 2026-12-17 (Codex round 4): the line is the plan as given (GIVEN), new each time it is given, so an older reply, or one
// given for other code, never counts; the ready-requests way has no browser receipt to read.
const planLine = (hex) => `plan ${hex.slice(0, 16)}`;
const runKey = (run) => sha(JSON.stringify([run.at, run.planSha, run.stepsSha, run.tree]));
export async function tried(o, env = process.env) {
  need(o, ['repo', 'notes', 'words'], 'tried');
  const top = topOf(o.repo);
  const notes = outside(path.resolve(o.notes), top, 'the notes folder');
  outside(stateDir(env), top, 'the state folder');
  const tree = workTreeId(top);
  const { kind } = find(top, { env }).record.way;
  const sanad = kind === 'requests' ? null : sanadTry(notes, tree);
  if (sanad && sanad.why) return { code: 1, lines: [`not recorded — Sanad's try is not recorded; run it again first (${sanad.why})`] };
  const g = readSaved(path.join(notes, GIVEN)), given = g.value;
  const stale = g.why ? `the record of the plan given cannot be read (${g.why})`
    : !given || !/^plan [0-9a-f]{16}$/.test(given.line) || !Array.isArray(given.lines) || !given.lines.every((l) => typeof l === 'string') || !given.lines.some((l) => l.includes(given.line)) ? 'no plan was given yet (try-it.mjs plan)'
    : !tree || given.tree !== tree || given.kind !== kind || given.run !== (sanad ? runKey(sanad.run) : '') ? 'the code or Sanad\'s try changed since the plan was given: give it again' : '';
  if (stale) return { code: 1, lines: [`not recorded — ${stale}`] };
  let n = null;
  try { const { lastReply } = await import('./notes.mjs'); n = (lastReply({ repo: top, after: given.lines }) || {}).newest; } catch { n = null; }
  const why = !n ? 'no message the owner typed could be read in the session log'
    : n.unreadable || n.dialogLater || n.cut ? 'his newest typed message is not certain (a later log line cannot be read, a question dialog came after it, or the host\'s text is inside it)'
    : !n.afterSeen ? 'his newest typed message came before this plan was given'
    : norm(n.text) !== norm(o.words) ? 'these words are not the owner\'s whole newest message, word for word' : '';
  if (why) return { code: 1, lines: [`not recorded — ${why}: only his own typed result is recorded`] };
  const file = path.join(notes, TRIED);
  const old = readSaved(file);
  if (old.why || (!old.missing && !(old.value && Array.isArray(old.value.results)))) return { code: 1, lines: [`not recorded — the results file ${slash(file)} cannot be read (${old.why || 'no results list'}): it is kept as it is; mend or move it, then record again`] };
  const results = [...(old.missing ? [] : old.value.results), { by: 'owner', humanProvided: true, words: n.text, way: kind, plan: given.line, ...(sanad ? { planSha: sanad.run.planSha } : {}), tree, at: new Date().toISOString() }];
  writeFile(file, JSON.stringify({ results }, null, 2) + '\n');
  return { code: 0, lines: [`TRIED BY THE OWNER (human-provided): "${norm(n.text)}"`] };
}

// ---- the command line ------------------------------------------------------------------------------------------

function parse(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--refresh') { o.refresh = true; continue; }
    if (!k.startsWith('--')) throw usage(`word ${i + 1} is not an option; quote a value that holds a space`);
    if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) throw usage(`${k} needs a value`);
    o[k.slice(2)] = argv[++i];
  }
  return o;
}
/** { code, out } for the command line. */
export async function main(argv, env = process.env) {
  try {
    const [cmd, ...rest] = argv;
    const o = parse(rest);
    if (cmd === 'find') {
      if (!text(o.repo)) throw usage('find needs --repo');
      const { record, file, reused } = find(o.repo, { refresh: Boolean(o.refresh), env });
      const lines = [...wayLines(record.way), ...(record.skipped || []).map((x) => `  not used (not sure): ${x}`),
        reused ? `  reused: ${slash(file)} (found ${record.at}; --refresh finds again)` : `  saved: ${slash(file)} (outside the repository; reused next time, --refresh finds again)`];
      return { code: 0, out: lines.join('\n') + '\n' };
    }
    if (cmd === 'plan') {
      // 2026-12-19 (owner, 1.6.3 item 1): the way to try the change is given only when every review and the promise check pass
      // on the final code; else the open points print in its place. --nothing names the task too, when it can.
      if (text(o.repo) && text(o.notes)) {
        const { notReadyLines } = await import('./open-points.mjs');
        const { lines } = await notReadyLines({ repo: o.repo, notes: o.notes });
        if (lines.length) return { code: 1, out: `TRY IT: not given, the change is not ready\n${lines.join('\n')}\n` };
      }
      const r = plan(o, env);
      return { code: r.code, out: r.lines.join('\n') + '\n' };
    }
    if (cmd === 'tried') { const r = await tried(o, env); return { code: r.code, out: r.lines.join('\n') + '\n' }; }
    throw usage('give one of find, plan, tried');
  } catch (e) {
    if (e instanceof UsageError) return { code: 2, out: `TRY-IT: ${e.message}\n` };
    throw e;
  }
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then(({ code, out }) => {
    (code === 2 ? process.stderr : process.stdout).write(out);
    process.exitCode = code;
  }, (e) => { process.stderr.write(`TRY-IT: ${e.message}\n`); process.exitCode = 1; });
}
