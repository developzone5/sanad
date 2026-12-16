// try-it.mjs (2026-12-15, owner, 1.5.0 items 11, 12 and 13): before the push question, a way for the owner to try the
// change: the way in found in order (the API's docs page, else the frontend, else ready requests), saved once per
// repository outside it; a plan with the user's own action last; given only after a passing browser run of that plan.
// try-it.mjs is new in 1.5.0: the file never imports it; each test runs it itself, so each test (not the file) fails on the
// code before it, on its own assertion.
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
const env = (state) => ({ ...process.env, SANAD_STATE_DIR: state });
// The tool's own words only: what it prints, and its usage line (TRY-IT: …) on stderr.
const run = (argv, state) => {
  const r = spawnSync(process.execPath, [TRY, ...argv], { env: env(state), encoding: 'utf8', windowsHide: true, timeout: 60000 });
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
const planArgs = (t) => ['plan', '--repo', t.dir, '--notes', t.notes, '--account', 'new user of your choice', '--steps-file', t.stepsFile];
// 2026-12-16 (Codex review PR 113, family 36): `tried` names the plan's account too; a run of another plan is not this one.
const triedArgs = (t, ...more) => ['tried', '--repo', t.dir, '--notes', t.notes, '--account', 'new user of your choice', '--steps-file', t.stepsFile, ...more];
// browser-check.mjs run's record of a finished run (its format: at, tree, channel, rows with passed).
const browserRun = (t, { channel = 'msedge', passed = true, at = new Date().toISOString(), tree = workTreeId(t.dir) } = {}) =>
  fs.writeFileSync(path.join(t.notes, 'browser.json'), JSON.stringify({ at, tree, channel, rows: [{ page: '/', role: 'User', lang: '', passed }] }));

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
  browserRun(t);
  assert.equal((await run(triedArgs(t), t.state)).code, 0);
  const r = await run(planArgs(t), t.state);
  assert.equal(r.code, 0, r.out);
  const lines = r.out.trimEnd().split('\n');
  const numbered = lines.filter((l) => /^ {2}\d+\. /.test(l));
  assert.deepEqual(numbered, ['  1. Open the sign-up page', '  2. Register a new account with a new email', '  3. Sign in as the new account']);
  const at = lines.indexOf('  3. Sign in as the new account');
  assert.equal(lines[at + 1], '  you should see: The home page greets the new account by name');
  assert.match(r.out, /^TRY IT: the project's frontend \(Vite\) — http:\/\/localhost:5173\/$/m);
  assert.match(r.out, /^ {2}account: new user of your choice$/m);
});

test('item 12: the plan is held until a passing browser run of the same plan is recorded', async () => {
  const t = task(STEPS);
  const r1 = await run(planArgs(t), t.state);
  assert.equal(r1.code, 1);
  assert.match(r1.out, /^TRY IT FIRST: run the path in the browser yourself: node .*browser-check\.mjs run --notes .* && node .*try-it\.mjs tried --repo .* --steps-file .*$/m);
  assert.match(r1.out, /why: no browser run of this plan is recorded/);
  assert.doesNotMatch(r1.out, /^ {2}1\. /m);
  // A failed browser run is not recorded, and the plan stays held.
  browserRun(t, { passed: false });
  const r2 = await run(triedArgs(t), t.state);
  assert.equal(r2.code, 1);
  assert.match(r2.out, /not recorded — the browser run did not pass/);
  assert.equal((await run(planArgs(t), t.state)).code, 1);
  // A passing run of this plan: recorded, and the plan is given.
  browserRun(t);
  const r3 = await run(triedArgs(t), t.state);
  assert.equal(r3.code, 0, r3.out);
  assert.match(r3.out, /^TRIED IN THE BROWSER: msedge, 1 row\(s\) passed/m);
  const r4 = await run(planArgs(t), t.state);
  assert.equal(r4.code, 0, r4.out);
  assert.match(r4.out, /tried first by Sanad in the browser \(msedge, 1 row\(s\) passed/);
  // The code changes after the run: held again.
  fs.writeFileSync(path.join(t.dir, 'web/src/App.jsx'), 'export default () => "changed";\n');
  const r5 = await run(planArgs(t), t.state);
  assert.equal(r5.code, 1);
  assert.match(r5.out, /why: the code changed since the browser run/);
});

test('item 12: an API-only run does not count', async () => {
  const t = task(STEPS);
  // The builder reports a run by curl: not recorded.
  const r1 = await run(triedArgs(t, '--by', 'curl'), t.state);
  assert.equal(r1.code, 1);
  assert.match(r1.out, /not recorded — a run by curl does not count: only a run in the browser does .* an API run \(curl, fetch\) never counts/);
  // A run record that names no browser (as a fetch script would write it): not recorded either.
  browserRun(t, { channel: 'fetch' });
  const r2 = await run(triedArgs(t), t.state);
  assert.equal(r2.code, 1);
  assert.match(r2.out, /not recorded — the recorded run was not in a browser \(fetch\): an API run \(curl, fetch\) does not count/);
  assert.equal(fs.existsSync(path.join(t.notes, 'try-it-tried.json')), false);
  // A record written by hand next to it does not open the plan: the run behind it is no browser run.
  fs.writeFileSync(path.join(t.notes, 'try-it-tried.json'), JSON.stringify({ hash: 'x', runAt: 'y' }));
  const r3 = await run(planArgs(t), t.state);
  assert.equal(r3.code, 1);
  assert.match(r3.out, /^TRY IT FIRST: /m);
});

test('item 12: a changed plan needs a new browser run; one run is bound to one plan', async () => {
  const t = task(STEPS);
  browserRun(t, { at: '2026-12-15T10:00:00.000Z' });
  assert.equal((await run(triedArgs(t), t.state)).code, 0);
  assert.equal((await run(planArgs(t), t.state)).code, 0);
  // The user step changes: the plan is held, and the same run cannot be recorded for the new plan.
  fs.writeFileSync(t.stepsFile, JSON.stringify({ ...STEPS, userStep: 'Sign in as the new account and open the profile' }));
  const r1 = await run(planArgs(t), t.state);
  assert.equal(r1.code, 1);
  assert.match(r1.out, /why: the plan changed since its browser run: a changed plan needs a new run/);
  const r2 = await run(triedArgs(t), t.state);
  assert.equal(r2.code, 1);
  assert.match(r2.out, /this browser run was recorded for another plan: a changed plan needs a new browser run/);
  // A step changes too: still held. A new run of the new plan opens it.
  fs.writeFileSync(t.stepsFile, JSON.stringify({ ...STEPS, steps: ['Open the sign-up page'], userStep: 'Sign in as the new account and open the profile' }));
  assert.equal((await run(planArgs(t), t.state)).code, 1);
  browserRun(t, { at: '2026-12-15T10:05:00.000Z' });
  assert.equal((await run(triedArgs(t), t.state)).code, 0);
  const r3 = await run(planArgs(t), t.state);
  assert.equal(r3.code, 0, r3.out);
  assert.match(r3.out, /^ {2}2\. Sign in as the new account and open the profile$/m);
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
  // 2026-12-16 (Codex review PR 113, family 36): the passing browser run must have tried the plan's own page (/register).
  fs.writeFileSync(path.join(t.notes, 'browser.json'), JSON.stringify({ at: new Date().toISOString(), tree: workTreeId(t.dir), channel: 'msedge', rows: [{ page: '/register', role: 'User', lang: '', passed: true }] }));
  assert.equal((await run(triedArgs(t), t.state)).code, 0);
  assert.match((await run(planArgs(t), t.state)).out, /^TRY IT: the project's frontend \(Vite\) — http:\/\/localhost:5173\/register$/m);
});

test('item 11: ready requests are written to the state folder, never to the repository', async () => {
  const state = tmp('tryit-state-');
  const dir = repo({ 'src/handler.go': 'package main\n' });
  const notes = tmp('tryit-notes-');
  const stepsFile = path.join(notes, 'try-it-steps.json');
  fs.writeFileSync(stepsFile, JSON.stringify({ steps: ['Start the API'], userStep: 'Sign in as the new account with the second request', see: 'HTTP 200 and a token', requests: ['curl -s http://localhost:8080/users -d \'{"name":"a"}\'', 'curl -s http://localhost:8080/login'] }));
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
