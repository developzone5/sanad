// try-it.mjs (2026-12-15, owner, 1.5.0 items 11, 12 and 13): before the push question, a way for the owner to try the
// change: the way in found in order (the API's docs page, else the frontend, else ready requests), saved once per
// repository outside it; a plan with the user's own action last; given only after a passing browser run of that plan.
// try-it.mjs is new in 1.5.0: the file never imports it; each test runs it itself, so each test (not the file) fails on the
// code before it, on its own assertion.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { workTreeId } from '../scripts/kept.mjs';

const TRY = fileURLToPath(new URL('../scripts/try-it.mjs', import.meta.url));
const roots = [];
// macOS gives /var a link to /private/var: every folder is taken by its real path.
const tmp = (p) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p))); roots.push(d); return d; };
test.after(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); });

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
// A small repository with the given files (and a first commit, so the code's tree can be read).
function repo(files) {
  const dir = tmp('tryit-repo-');
  git(dir, 'init', '-q');
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), typeof body === 'string' ? body : JSON.stringify(body, null, 2));
  }
  git(dir, 'add', '-A');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'init');
  return dir;
}
// Every file of the folder (the .git folder aside), by path and content: the same hash means no file was written.
function treeHash(dir) {
  const h = createHash('sha256');
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name === '.git') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), r);
      else h.update(r + '\0' + fs.readFileSync(path.join(d, e.name)) + '\0');
    }
  };
  walk(dir, '');
  return h.digest('hex');
}
// Session logs are read only from this test's own folders (SANAD_PROJECTS_DIR, SANAD_CODEX_DIR, no session id of the
// runner), never the real ~/.claude/projects or ~/.codex.
const env = (state, more = {}) => ({ ...process.env, SANAD_STATE_DIR: state, SANAD_PROJECTS_DIR: path.join(state, 'no-projects'), SANAD_CODEX_DIR: path.join(state, 'no-codex'), CLAUDE_CODE_SESSION_ID: '', ...more });
// The tool's own words only: what it prints, and its usage line (TRY-IT: …) on stderr.
const run = (argv, state, more = {}) => {
  const r = spawnSync(process.execPath, [TRY, ...argv], { env: env(state, more), encoding: 'utf8', windowsHide: true, timeout: 60000 });
  const own = String(r.stderr || '').split(/\r?\n/).filter((l) => l.startsWith('TRY-IT:'));
  return { code: r.status, out: String(r.stdout || '') + (own.length ? `${own.join('\n')}\n` : '') };
};

const CSPROJ = '<Project Sdk="Microsoft.NET.Sdk.Web">\n  <ItemGroup>\n    <PackageReference Include="Swashbuckle.AspNetCore" Version="6.6.2" />\n  </ItemGroup>\n</Project>\n';
const PROGRAM_DEV_ONLY = 'var app = builder.Build();\nif (app.Environment.IsDevelopment())\n{\n    app.UseSwagger();\n    app.UseSwaggerUI();\n}\napp.Run();\n';
const LAUNCH = { profiles: { http: { commandName: 'Project', applicationUrl: 'http://localhost:5080', environmentVariables: { ASPNETCORE_ENVIRONMENT: 'Production' } } } };
const VITE = { name: 'web', scripts: { dev: 'vite', build: 'vite build' }, devDependencies: { vite: '5.0.0' } };

test('item 11, order: the API docs page comes before the frontend, the frontend before ready requests', async () => {
  const state = tmp('tryit-state-');
  const both = repo({ 'Api/Api.csproj': CSPROJ, 'Api/Program.cs': PROGRAM_DEV_ONLY, 'Api/Properties/launchSettings.json': LAUNCH, 'web/package.json': VITE });
  const r1 = await run(['find', '--repo', both], state);
  assert.equal(r1.code, 0, r1.out);
  assert.match(r1.out, /^TRY-IT WAY: the API's own docs page \(ASP\.NET, Swashbuckle\.AspNetCore\) — http:\/\/localhost:5080\/swagger$/m);
  const front = repo({ 'web/package.json': VITE, 'README.md': 'hello\n' });
  const r2 = await run(['find', '--repo', front], state);
  assert.match(r2.out, /^TRY-IT WAY: the project's frontend \(Vite\) — http:\/\/localhost:5173\/$/m);
  assert.match(r2.out, /^ {2}start: cd web && npm run dev$/m);
  const none = repo({ 'lib/math.js': 'export const add = (a, b) => a + b;\n', 'package.json': { name: 'lib', scripts: { test: 'node --test' } } });
  const r3 = await run(['find', '--repo', none], state);
  assert.match(r3.out, /^TRY-IT WAY: ready requests — no address$/m);
});

test('item 11, each docs page kind: FastAPI /docs, springdoc swagger-ui, NestJS and Express from one plain literal', async () => {
  const state = tmp('tryit-state-');
  const fast = repo({ 'requirements.txt': 'uvicorn==0.30.0\nfastapi==0.115.0\n', 'app/main.py': 'from fastapi import FastAPI\napp = FastAPI()\n' });
  assert.match((await run(['find', '--repo', fast], state)).out, /^TRY-IT WAY: the API's own docs page \(FastAPI\) — http:\/\/127\.0\.0\.1:8000\/docs$/m);
  const pyproj = repo({ 'pyproject.toml': '[project]\nname = "x"\ndependencies = [\n  "fastapi>=0.110",\n]\n' });
  assert.match((await run(['find', '--repo', pyproj], state)).out, /\(FastAPI\) — http:\/\/127\.0\.0\.1:8000\/docs$/m);
  const spring = repo({ 'pom.xml': '<project><dependencies><dependency><groupId>org.springdoc</groupId><artifactId>springdoc-openapi-starter-webmvc-ui</artifactId></dependency></dependencies></project>\n',
    'src/main/resources/application.properties': 'server.port=8181\n' });
  const sp = await run(['find', '--repo', spring], state);
  assert.match(sp.out, /\(Spring, springdoc\) — http:\/\/localhost:8181\/swagger-ui\/index\.html$/m);
  assert.match(sp.out, /^ {2}start: mvn spring-boot:run$/m);
  const nest = repo({ 'package.json': { name: 'api', scripts: { 'start:dev': 'nest start --watch' }, dependencies: { '@nestjs/swagger': '7.0.0' } },
    'src/main.ts': "SwaggerModule.setup('api', app, document);\nawait app.listen(3000);\n" });
  const ne = await run(['find', '--repo', nest], state);
  assert.match(ne.out, /\(NestJS, @nestjs\/swagger\) — http:\/\/localhost:3000\/api$/m);
  assert.match(ne.out, /^ {2}start: npm run start:dev$/m);
  const express = repo({ 'package.json': { name: 'api', scripts: { start: 'node server.js' }, dependencies: { 'swagger-ui-express': '5.0.0' } },
    'server.js': "app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(doc));\napp.listen(process.env.PORT || 4000, () => {});\n" });
  assert.match((await run(['find', '--repo', express], state)).out, /\(Express, swagger-ui-express\) — http:\/\/localhost:4000\/api-docs$/m);
});

test('item 11, not sure falls to the next way: two docs paths, or a docs page turned off in code, give the frontend', async () => {
  const state = tmp('tryit-state-');
  const twoPaths = repo({ 'package.json': { name: 'api', dependencies: { 'swagger-ui-express': '5.0.0' } },
    'server.js': "app.use('/a-docs', swaggerUi.serve, x);\napp.use('/b-docs', swaggerUi.serve, y);\napp.listen(4000);\n", 'web/package.json': VITE });
  const r1 = await run(['find', '--repo', twoPaths], state);
  assert.match(r1.out, /^TRY-IT WAY: the project's frontend \(Vite\)/m);
  assert.match(r1.out, /^ {2}not used \(not sure\): Express, swagger-ui-express: 2 docs paths/m);
  const off = repo({ 'requirements.txt': 'fastapi\n', 'main.py': 'app = FastAPI(docs_url=None)\n' });
  const r2 = await run(['find', '--repo', off], state);
  assert.match(r2.out, /^TRY-IT WAY: ready requests/m);
  assert.match(r2.out, /not used \(not sure\): FastAPI: main\.py sets docs_url or openapi_url to None/);
  // A package that only shares a prefix is no entry of that package.
  const prefix = repo({ 'requirements.txt': 'fastapi-users==13.0.0\n' });
  assert.match((await run(['find', '--repo', prefix], state)).out, /^TRY-IT WAY: ready requests/m);
});

test('item 11, a docs page off outside Development: the local-only switch is named, and no repository file changes', async () => {
  const state = tmp('tryit-state-');
  const dir = repo({ 'Api/Api.csproj': CSPROJ, 'Api/Program.cs': PROGRAM_DEV_ONLY, 'Api/Properties/launchSettings.json': LAUNCH });
  const before = treeHash(dir);
  const status = git(dir, 'status', '--porcelain');
  const r = await run(['find', '--repo', dir], state);
  assert.match(r.out, /^ {2}start: ASPNETCORE_ENVIRONMENT=Development dotnet run --project Api\/Api\.csproj$/m);
  assert.match(r.out, /^ {2}switch on: ASPNETCORE_ENVIRONMENT=Development on the start command \(for this local run only; no repository file changes\): the docs page is on in Development only$/m);
  const spring = repo({ 'build.gradle': "dependencies { implementation 'org.springdoc:springdoc-openapi-starter-webmvc-ui:2.5.0' }\n",
    'src/main/resources/application.properties': 'springdoc.swagger-ui.enabled=false\n', gradlew: '#!/bin/sh\n' });
  const springBefore = treeHash(spring);
  const sp = await run(['find', '--repo', spring], state);
  assert.match(sp.out, /^ {2}start: SPRINGDOC_APIDOCS_ENABLED=true SPRINGDOC_SWAGGERUI_ENABLED=true \.\/gradlew bootRun$/m);
  assert.match(sp.out, /switch on: SPRINGDOC_APIDOCS_ENABLED=true SPRINGDOC_SWAGGERUI_ENABLED=true on the start command \(for this local run only/);
  // Nothing written in either repository: same files, same contents, same git status.
  assert.equal(treeHash(dir), before);
  assert.equal(git(dir, 'status', '--porcelain'), status);
  assert.equal(treeHash(spring), springBefore);
  // A docs page that is on in every environment needs no switch.
  const on = repo({ 'Api/Api.csproj': CSPROJ, 'Api/Program.cs': 'var app = builder.Build();\napp.UseSwagger();\napp.UseSwaggerUI();\napp.Run();\n' });
  assert.doesNotMatch((await run(['find', '--repo', on], state)).out, /switch on:/);
});

test('item 11, what is found is saved once per repository outside it, reused next time; --refresh finds again', async () => {
  const state = tmp('tryit-state-');
  const dir = repo({ 'web/package.json': VITE });
  const before = treeHash(dir);
  const r1 = await run(['find', '--repo', dir], state);
  const saved = /^ {2}saved: (.+) \(outside the repository/m.exec(r1.out);
  assert.ok(saved, r1.out);
  const file = saved[1];
  assert.ok(fs.existsSync(file));
  assert.ok(fs.realpathSync(file).startsWith(path.join(state, 'try-it')), file);
  assert.equal(fs.readdirSync(path.join(state, 'try-it')).length, 1);
  assert.equal(treeHash(dir), before);
  const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(rec.way.kind, 'frontend');
  // The repository gains a docs page: the saved finding is reused until --refresh.
  fs.writeFileSync(path.join(dir, 'requirements.txt'), 'fastapi==0.115.0\n');
  const r2 = await run(['find', '--repo', dir], state);
  assert.match(r2.out, /^TRY-IT WAY: the project's frontend \(Vite\)/m);
  assert.match(r2.out, /^ {2}reused: .+ \(found .+; --refresh finds again\)$/m);
  const r3 = await run(['find', '--repo', dir, '--refresh'], state);
  assert.match(r3.out, /^TRY-IT WAY: the API's own docs page \(FastAPI\)/m);
  assert.equal(fs.readdirSync(path.join(state, 'try-it')).length, 1);
  // A state folder set inside the repository is refused: no Sanad file goes there.
  const inside = await run(['find', '--repo', dir, '--refresh'], path.join(dir, '.sanad-state'));
  assert.equal(inside.code, 2);
  assert.match(inside.out, /would be inside the repository/);
  assert.equal(fs.existsSync(path.join(dir, '.sanad-state')), false);
});

// A task: a repository with a frontend, its notes folder, a steps file.
function task(steps) {
  const dir = repo({ 'web/package.json': VITE, 'web/src/App.jsx': 'export default () => null;\n' });
  const notes = tmp('tryit-notes-');
  const stepsFile = path.join(notes, 'try-it-steps.json');
  fs.writeFileSync(stepsFile, JSON.stringify(steps));
  return { dir, notes, stepsFile, state: tmp('tryit-state-') };
}
const STEPS = { steps: ['Open the sign-up page', 'Register a new account with a new email'], userStep: 'Sign in as the new account', see: 'The home page greets the new account by name' };
const ACCOUNT = 'new.user@example.test';
const planArgs = (t) => ['plan', '--repo', t.dir, '--notes', t.notes, '--account', ACCOUNT, '--steps-file', t.stepsFile];
// 2026-12-16 (Codex recheck PR 113, family 36, round 3): the browser check is the owner's; `tried` records his own typed
// result only. This repository's session log, as Claude Code writes it (pr3-browser-accounts.test.mjs's shape), in the
// test's own projects folder: { user } is a message the owner typed, { said } what Sanad printed. Returns the env to read it.
function sessionLog(t, rows) {
  const projects = path.join(t.notes, 'projects');
  // Named from the folder's long name, as the session's own folder is: on Windows the temp folder is a short name
  // (RUNNER~1) that git, and so try-it.mjs, gives in full.
  const folder = path.join(projects, fs.realpathSync.native(t.dir).replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'session.jsonl'), rows.map((x, i) => JSON.stringify(x.user !== undefined
    ? { type: 'user', message: { role: 'user', content: x.user }, timestamp: new Date(Date.UTC(2026, 11, 16, 9, 0, i)).toISOString(), origin: { kind: 'human' }, userType: 'external', promptId: 'p' + i }
    : { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: x.said }] }, timestamp: new Date(Date.UTC(2026, 11, 16, 9, 0, i)).toISOString() }) + '\n').join(''));
  return { SANAD_PROJECTS_DIR: projects };
}
// Sanad's own try (round 3): the receipt browser-check.mjs run writes, of the browser plan file next to it (its sha), this
// code (its tree), every step signed in, saw its text and passed. `more` changes the receipt.
function sanadTried(t, more = {}) {
  const planText = JSON.stringify({ url: 'http://localhost:5173', pages: ['/'], roles: ['User'], lines: [{ id: 'T1', see: ['Welcome'] }] });
  fs.writeFileSync(path.join(t.notes, 'browser-plan.json'), planText);
  // 2026-12-17 (round 4): the receipt also holds the steps file's sha (browser-check run --steps-file).
  fs.writeFileSync(path.join(t.notes, 'browser.json'), JSON.stringify({ at: new Date().toISOString(), tree: workTreeId(t.dir), channel: 'msedge', planSha: createHash('sha256').update(planText).digest('hex'),
    stepsSha: createHash('sha256').update(fs.readFileSync(t.stepsFile, 'utf8')).digest('hex'),
    rows: [{ page: '/', role: 'User', lang: '', opened: 'http://localhost:5173/', ended: 'http://localhost:5173/', signedIn: true, saw: true, passed: true }], ...more }));
}

test('item 13: a plan without userStep is refused; steps with no userStep, an empty one, or one repeated is refused', async () => {
  const t = task({ steps: ['Open the sign-up page', 'Sign in as the new account'], see: 'the home page' });
  const r1 = await run(planArgs(t), t.state);
  assert.equal(r1.code, 2);
  assert.match(r1.out, /userStep is missing: the last step is the action a real user takes \(for example: sign in as the new account\); give it as userStep, not as the last of steps/);
  fs.writeFileSync(t.stepsFile, JSON.stringify({ see: 'x' }));
  assert.match((await run(planArgs(t), t.state)).out, /userStep is missing: the action a real user takes/);
  fs.writeFileSync(t.stepsFile, JSON.stringify({ steps: ['a'], userStep: '  ', see: 'x' }));
  assert.match((await run(planArgs(t), t.state)).out, /userStep is empty/);
  fs.writeFileSync(t.stepsFile, JSON.stringify({ steps: ['Sign in as the new account'], userStep: 'Sign in as  the new account', see: 'x' }));
  assert.match((await run(planArgs(t), t.state)).out, /userStep repeats one of steps/);
  // No steps file and no --nothing: the plan is asked, never skipped.
  const r5 = await run(['plan', '--repo', t.dir, '--notes', t.notes, '--account', 'a'], t.state);
  assert.equal(r5.code, 2);
  assert.match(r5.out, /plan needs --steps-file <json> .*, or --nothing "<reason>"/);
});

test('item 13: the user step is printed last, after the steps, before what to see', async () => {
  const t = task(STEPS);
  sanadTried(t);
  const r = await run(planArgs(t), t.state);
  assert.equal(r.code, 0, r.out);
  const lines = r.out.trimEnd().split('\n');
  const numbered = lines.filter((l) => /^ {2}\d+\. /.test(l));
  assert.deepEqual(numbered, ['  1. Open the sign-up page', '  2. Register a new account with a new email', '  3. Sign in as the new account']);
  const at = lines.indexOf('  3. Sign in as the new account');
  assert.equal(lines[at + 1], '  you should see: The home page greets the new account by name');
  assert.match(r.out, /^TRY IT: the project's frontend \(Vite\) — http:\/\/localhost:5173\/$/m);
  assert.match(r.out, /^ {2}account: new\.user@example\.test$/m);
});

// 2026-12-16 (owner, PR 113 family 36, round 3): item 12 in two steps. Sanad tries first: the plan is held until
// browser-check.mjs's own receipt counts (the plan file it ran unchanged, this code, every step yes). Then the owner's own
// try. A run that is not in a real browser (curl, fetch) or a hand-written record never counts.
test('item 12: the plan is held until Sanad\'s own browser try counts; then it names both tries, Sanad\'s first', async () => {
  const t = task(STEPS);
  const r1 = await run(planArgs(t), t.state);
  assert.equal(r1.code, 1, r1.out);
  assert.match(r1.out, /^Sanad's try is not recorded; run it again: node .*browser-check\.mjs run --notes .* --repo .*$/m);
  assert.doesNotMatch(r1.out, /^ {2}1\. /m);
  // A fetch run's record, or a hand-written try record: still held.
  sanadTried(t, { channel: 'fetch' });
  fs.writeFileSync(path.join(t.notes, 'try-it-tried.json'), JSON.stringify({ hash: 'x', runAt: 'y' }));
  assert.equal((await run(planArgs(t), t.state)).code, 1);
  // A failed step: held.
  sanadTried(t, { rows: [{ page: '/', signedIn: true, saw: true, passed: false }] });
  assert.equal((await run(planArgs(t), t.state)).code, 1);
  // Sanad's passing try of this code: given, naming both tries.
  sanadTried(t);
  const r2 = await run(planArgs(t), t.state);
  assert.equal(r2.code, 0, r2.out);
  assert.match(r2.out, /^ {2}tried in the browser: first by Sanad \(msedge, 1 step\(s\) passed, \S+, plan [0-9a-f]{16}\); then by you, the owner — Sanad records only your own typed result, as yours \(human-provided\)$/m);
  // The code changes after the run: held again.
  fs.writeFileSync(path.join(t.dir, 'web/src/App.jsx'), 'export default () => "changed";\n');
  const r3 = await run(planArgs(t), t.state);
  assert.equal(r3.code, 1, r3.out);
  assert.match(r3.out, /why: the code changed since the browser run/);
});

test('item 12: only the owner\'s own typed result is recorded, as human-provided; a run reported by curl or a receipt is not', async () => {
  const t = task(STEPS);
  const said = 'I tried it: the new account signs in.';
  // Sanad's own try counts, the plan was given (its plan line is in the log), then the owner typed his result.
  sanadTried(t);
  const given = (await run(planArgs(t), t.state)).out;
  assert.match(given, /plan [0-9a-f]{16}/);
  const log = sessionLog(t, [{ said: given }, { user: said }]);
  const tried = (...more) => run(['tried', '--repo', t.dir, '--notes', t.notes, ...more], t.state, log);
  // A run reported by curl, or by a browser, with no words of the owner: a usage error.
  const r1 = await tried('--by', 'curl');
  assert.equal(r1.code, 2, r1.out);
  assert.match(r1.out, /tried needs --words/);
  // Words he did not type: not recorded.
  const r2 = await tried('--words', 'It works');
  assert.equal(r2.code, 1, r2.out);
  assert.match(r2.out, /^not recorded — these words are not the owner's whole newest message/m);
  assert.equal(fs.existsSync(path.join(t.notes, 'try-it-tried.json')), false);
  // His whole newest message: recorded as his.
  const r3 = await tried('--words', said);
  assert.equal(r3.code, 0, r3.out);
  assert.match(r3.out, /^TRIED BY THE OWNER \(human-provided\): "I tried it: the new account signs in\."$/m);
  const { results } = JSON.parse(fs.readFileSync(path.join(t.notes, 'try-it-tried.json'), 'utf8'));
  assert.equal(results.length, 1);
  assert.deepEqual([results[0].by, results[0].humanProvided, results[0].words], ['owner', true, said]);
  // A notes folder inside the repository is refused: no Sanad file goes there.
  const inside = await run(['tried', '--repo', t.dir, '--notes', path.join(t.dir, 'notes'), '--words', said], t.state, log);
  assert.equal(inside.code, 2, inside.out);
  assert.match(inside.out, /would be inside the repository/);
});

test('item 11: a change with nothing to try says so plainly; another address than the way in found is refused', async () => {
  const r = run(['plan', '--nothing', 'a text-only change to the README'], tmp('tryit-state-'));
  assert.equal(r.out, 'nothing to try: a text-only change to the README\n');
  assert.equal(r.code, 0);
  assert.equal(run(['plan', '--nothing', ' '], tmp('tryit-state-')).code, 2);
  const t = task({ ...STEPS, way: 'http://localhost:9999/admin' });
  const r2 = await run(planArgs(t), t.state);
  assert.equal(r2.code, 2);
  assert.match(r2.out, /way is a page on the way in found \(http:\/\/localhost:5173\)/);
  // A page on the way in found is the way in of the plan.
  fs.writeFileSync(t.stepsFile, JSON.stringify({ ...STEPS, way: '/register' }));
  sanadTried(t);
  assert.match((await run(planArgs(t), t.state)).out, /^TRY IT: the project's frontend \(Vite\) — http:\/\/localhost:5173\/register$/m);
});

test('item 11: ready requests are written to the state folder, never to the repository', async () => {
  const state = tmp('tryit-state-');
  const dir = repo({ 'src/handler.go': 'package main\n' });
  const notes = tmp('tryit-notes-');
  const stepsFile = path.join(notes, 'try-it-steps.json');
  fs.writeFileSync(stepsFile, JSON.stringify({ steps: ['Start the API'], userStep: 'Sign in as the new account with the second request', see: 'HTTP 200 and a token', requests: [['curl', '-s', '-X', 'POST', 'http://localhost:8080/users', '-d', 'name=a'], ['curl', '-s', 'http://localhost:8080/login']] }));
  const before = treeHash(dir);
  const r = await run(['plan', '--repo', dir, '--notes', notes, '--account', 'a new user', '--steps-file', stepsFile], state);
  assert.equal(r.code, 0, r.out);
  const file = /^ {2}requests: (.+)$/m.exec(r.out)[1];
  assert.ok(fs.realpathSync(file).startsWith(path.join(state, 'try-it')), file);
  assert.match(fs.readFileSync(file, 'utf8'), /^curl -s http:\/\/localhost:8080\/login$/m);
  assert.match(r.out, /tried in a browser: no — this project has no page to open/);
  assert.match(r.out, /^ {2}2\. Sign in as the new account with the second request\n {2}you should see: HTTP 200 and a token$/m);
  assert.equal(treeHash(dir), before);
});
