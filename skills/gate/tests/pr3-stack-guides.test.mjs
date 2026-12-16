// PR 3 item 3 (D5): expert guides by stack. guidesFor(stack) names the exact playbook files of the stack and the seats
// it calls for; `stack.mjs --guides` prints the paths. An unproven stack gets no playbook, and the line says why.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as stackModule from '../scripts/stack.mjs';

// A namespace import, so the old stack.mjs (no guidesFor, no PLAYBOOK_DIR) loads and each test fails on its assertion.
const { parse, PLAYBOOK_DIR } = stackModule;
const guidesFor = (...a) => { assert.equal(typeof stackModule.guidesFor, 'function', 'stack.mjs has no guidesFor'); return stackModule.guidesFor(...a); };

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '..', 'scripts', 'stack.mjs');
const playbooks = path.resolve(here, '..', '..', 'braintrust', 'playbooks').replace(/\\/g, '/');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr3-stack-guides-'));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const csproj = (tfm, pkgs) => `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>${tfm}</TargetFramework></PropertyGroup><ItemGroup>${pkgs.map(([n, v]) => `<PackageReference Include="${n}"${v ? ` Version="${v}"` : ''} />`).join('')}</ItemGroup></Project>`;
const DOTNET_MYSQL_REACT = {
  'Api/Api.csproj': csproj('net9.0', [['Microsoft.EntityFrameworkCore', '9.0.1'], ['Pomelo.EntityFrameworkCore.MySql', '9.0.0']]),
  'web/package.json': JSON.stringify({ dependencies: { react: '^19.2.0' }, devDependencies: { vite: '^7.1.2' } }),
  'docker-compose.yml': 'services:\n  db:\n    image: mysql:8.4\n',
};
const book = (name) => playbooks + '/' + name;

test('the playbook folder is this plugin\'s braintrust/playbooks, and every named file exists', () => {
  assert.equal(PLAYBOOK_DIR, playbooks);
  for (const name of ['dotnet.md', 'react.md', 'nextjs.md', 'mysql.md', 'sqlserver.md', 'postgresql.md']) assert.ok(fs.existsSync(book(name)), name);
});

test('.NET + MySQL + React: dotnet, react and mysql playbooks; database and client-state seats', () => {
  const g = guidesFor(parse(Object.entries(DOTNET_MYSQL_REACT)));
  assert.deepEqual(g.playbooks, [book('dotnet.md'), book('react.md'), book('mysql.md')]);
  assert.deepEqual(g.seats, { database: true, clientState: true });
  for (const p of g.playbooks) { assert.ok(g.line.includes(p), p); assert.ok(fs.existsSync(p), p); }
  assert.match(g.line, /seats: database, client state/);
  assert.doesNotMatch(g.line, /the stack's playbooks/);
});

test('Next.js with Prisma on PostgreSQL: react, nextjs and postgresql playbooks; no dotnet', () => {
  const g = guidesFor(parse([
    ['package.json', JSON.stringify({ dependencies: { next: '15.1.0', react: '19.0.0', '@prisma/client': '6.0.0' } })],
    ['prisma/schema.prisma', 'datasource db {\n  provider = "postgresql"\n  url = env("DATABASE_URL")\n}\n'],
  ]));
  assert.deepEqual(g.playbooks, [book('react.md'), book('nextjs.md'), book('postgresql.md')]);
  assert.deepEqual(g.seats, { database: true, clientState: true });
});

test('no database and no ORM: seats.database is false; React alone gives react.md and the client-state seat', () => {
  const react = guidesFor(parse([['package.json', JSON.stringify({ dependencies: { react: '19.0.0' } })]]));
  assert.deepEqual(react.playbooks, [book('react.md')]);
  assert.deepEqual(react.seats, { database: false, clientState: true });
  const api = guidesFor(parse([['Api/Api.csproj', csproj('net9.0', [['Serilog', '4.0.0']])]]));
  assert.deepEqual(api.playbooks, [book('dotnet.md')]);
  assert.deepEqual(api.seats, { database: false, clientState: false });
  assert.match(api.line, /no database or client-state seat/);
  // An ORM alone (EF Core with no provider found, or Dapper) still seats the database expert.
  const ef = guidesFor(parse([['Api/Api.csproj', csproj('net9.0', [['Microsoft.EntityFrameworkCore', '9.0.1']])]]));
  assert.equal(ef.seats.database, true);
  const dapper = guidesFor(parse([['Api/Api.csproj', csproj('net9.0', [['Dapper', '2.1.0']])]]));
  assert.equal(dapper.seats.database, true);
  assert.deepEqual(dapper.playbooks, [book('dotnet.md')]);
});

test('Python only: no playbook, and the line says why', () => {
  const g = guidesFor(parse([['pyproject.toml', '[project]\nname = "x"\n']]));
  assert.deepEqual(g.playbooks, []);
  assert.match(g.line, /^Playbooks: none — the stack is not proven \(/);
  assert.match(g.line, /language: Python \(pyproject\.toml\)/);
  assert.equal(g.seats.clientState, false);
  // A part with a playbook beside an unproven part gets none either: its rules would cover a part of the code only.
  const mixed = guidesFor(parse([['web/package.json', JSON.stringify({ dependencies: { react: '19.0.0' } })], ['api/requirements.txt', 'flask\n']]));
  assert.deepEqual(mixed.playbooks, []);
  assert.match(mixed.line, /not proven/);
});

test('a stack that was not read: no playbook and a plain line', () => {
  const g = guidesFor(null);
  assert.deepEqual(g.playbooks, []);
  assert.match(g.line, /the stack was not read/);
});

test('CLI --guides prints the exact paths; with --json, the guides object', () => {
  const repo = fs.mkdtempSync(path.join(root, 'repo-'));
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
  for (const [n, t] of Object.entries(DOTNET_MYSQL_REACT)) { fs.mkdirSync(path.dirname(path.join(repo, n)), { recursive: true }); fs.writeFileSync(path.join(repo, n), t); }
  git('add', '-A'); git('commit', '-qm', 'fixture');
  const env = { ...process.env, SANAD_STATE_DIR: path.join(root, 'cli-state') };
  const plain = spawnSync(process.execPath, [script, '--repo', repo, '--guides'], { encoding: 'utf8', env });
  assert.equal(plain.status, 0, plain.stderr);
  assert.equal(plain.stdout.trim(), `Playbooks: ${book('dotnet.md')}, ${book('react.md')}, ${book('mysql.md')} · seats: database, client state`);
  const json = spawnSync(process.execPath, [script, '--repo', repo, '--guides', '--json'], { encoding: 'utf8', env });
  assert.equal(json.status, 0, json.stderr);
  const g = JSON.parse(json.stdout);
  assert.deepEqual(g.playbooks, [book('dotnet.md'), book('react.md'), book('mysql.md')]);
  assert.deepEqual(g.seats, { database: true, clientState: true });
  // Without --guides the stack line is printed as before.
  const before = spawnSync(process.execPath, [script, '--repo', repo], { encoding: 'utf8', env });
  assert.match(before.stdout, /^Stack: \.NET 9 · EF Core 9 · MySQL 8\.4 · React 19 \+ Vite 7 · proven$/m);
});
