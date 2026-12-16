import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parse, readStack, cacheDir } from '../scripts/stack.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-'));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

function repoWith(files) {
  const repo = fs.mkdtempSync(path.join(root, 'repo-'));
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
  for (const [n, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(repo, n)), { recursive: true }); fs.writeFileSync(path.join(repo, n), t); }
  git('add', '-A'); git('commit', '-qm', 'fixture');
  return { repo, git };
}

const csproj = (tfm, pkgs) => `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>${tfm}</TargetFramework></PropertyGroup><ItemGroup>${pkgs.map(([n, v]) => `<PackageReference Include="${n}"${v ? ` Version="${v}"` : ''} />`).join('')}</ItemGroup></Project>`;

test('.NET with MySQL, React and Vite: versions come from the files', () => {
  const s = parse([
    ['Api/Api.csproj', csproj('net9.0', [['Microsoft.EntityFrameworkCore', '9.0.1'], ['Pomelo.EntityFrameworkCore.MySql', '9.0.0']])],
    ['Api.Tests/Api.Tests.csproj', csproj('net9.0', [['xunit', '2.9.0']])],
    ['web/package.json', JSON.stringify({ dependencies: { react: '^19.2.0' }, devDependencies: { vite: '^7.1.2', vitest: '^3.0.0' } })],
    ['docker-compose.yml', 'services:\n  db:\n    image: mysql:8.4\n'],
  ]);
  assert.equal(s.line, '.NET 9 · EF Core 9 · MySQL 8.4 · React 19 + Vite 7 · tests: xUnit, Vitest');
});

test('SQL Server through central package versions, and PostgreSQL through Npgsql', () => {
  const sql = parse([
    ['Directory.Packages.props', '<Project><ItemGroup><PackageVersion Include="Microsoft.EntityFrameworkCore.SqlServer" Version="10.0.0" /></ItemGroup></Project>'],
    ['App/App.csproj', csproj('net10.0', [['Microsoft.EntityFrameworkCore.SqlServer', '']])],
    ['compose.yaml', 'services:\n  sql:\n    image: "mcr.microsoft.com/mssql/server:2022-latest"\n'],
  ]);
  assert.equal(sql.line, '.NET 10 · EF Core 10 · SQL Server 2022');
  const pg = parse([['App/App.csproj', csproj('net8.0', [['Npgsql.EntityFrameworkCore.PostgreSQL', '8.0.4']])], ['docker-compose.yml', 'services:\n  pg:\n    image: postgres:16-alpine\n']]);
  assert.equal(pg.line, '.NET 8 · EF Core 8 · PostgreSQL 16');
});

test('Next.js with Prisma on PostgreSQL', () => {
  const s = parse([
    ['package.json', JSON.stringify({ dependencies: { next: '15.1.0', react: '19.0.0', '@prisma/client': '6.0.0' }, devDependencies: { prisma: '6.0.0', '@playwright/test': '1.49.0' } })],
    ['prisma/schema.prisma', 'generator client { provider = "prisma-client-js" }\ndatasource db {\n  provider = "postgresql"\n  url = env("DATABASE_URL")\n}\n'],
  ]);
  assert.equal(s.line, 'Prisma · PostgreSQL · Next.js 15 (React 19) · tests: Playwright');
  assert.deepEqual(s.frontends, ['Next.js']);
});

test('a repository is read once, then again only when a stack file changes', () => {
  const { repo, git } = repoWith({ 'package.json': JSON.stringify({ dependencies: { react: '18.3.1' } }), 'src/a.js': 'x\n' });
  const first = readStack(repo);
  assert.equal(first.line, 'React 18');
  assert.equal(first.cached, false);
  fs.writeFileSync(path.join(repo, 'src', 'a.js'), 'y\n');
  assert.equal(readStack(repo).cached, true, 'a code edit keeps the saved line');
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ dependencies: { react: '19.0.0' } }));
  const changed = readStack(repo);
  assert.equal(changed.cached, false);
  assert.equal(changed.line, 'React 19', 'an uncommitted stack edit is read');
  git('add', '-A'); git('commit', '-qm', 'bump');
  assert.equal(readStack(repo).line, 'React 19');
});

test('vendored folders and broken files are ignored', () => {
  const { repo } = repoWith({ '.claude/skills/x/package.json': JSON.stringify({ dependencies: { next: '14.0.0' } }), 'package.json': '{ not json', 'README.md': 'x' });
  assert.equal(readStack(repo, { fresh: true }).line, 'no known stack files');
});

// 2026-12-11 (owner: "On the first task in a repo say whether its stack is proven or not"): proven means Sanad has
// playbooks for it: .NET, React or Next.js, and no database other than MySQL, SQL Server, PostgreSQL or SQLite.
test('proven: .NET with MySQL, React with SQLite, Next.js with PostgreSQL; the line is unchanged', () => {
  const dotnet = parse([
    ['Api/Api.csproj', csproj('net9.0', [['Pomelo.EntityFrameworkCore.MySql', '9.0.0']])],
    ['docker-compose.yml', 'services:\n  db:\n    image: mysql:8.4\n'],
  ]);
  assert.deepEqual([dotnet.line, dotnet.proven, dotnet.unproven], ['.NET 9 · EF Core 9 · MySQL 8.4', true, []]);
  const react = parse([['package.json', JSON.stringify({ dependencies: { react: '19.0.0', 'better-sqlite3': '11.0.0' } })]]);
  assert.deepEqual([react.line, react.proven], ['SQLite · React 19', true]);
  const next = parse([['package.json', JSON.stringify({ dependencies: { next: '15.1.0', react: '19.0.0', pg: '8.0.0' } })]]);
  assert.deepEqual([next.proven, next.unproven], [true, []]);
});

test('not proven: no known stack files, or a server with a database but no .NET, React or Next.js', () => {
  const none = parse([]);
  assert.deepEqual([none.line, none.proven, none.unproven], ['no known stack files', false, ['no .NET, React or Next.js project found']]);
  const goOnly = parse([['go.mod', 'module example.com/app\n\ngo 1.23\n'], ['main.go', 'package main\n']]);
  assert.deepEqual([goOnly.line, goOnly.proven, goOnly.unproven], ['no known stack files', false, ['no .NET, React or Next.js project found', 'language: Go (go.mod)']]);
  const express = parse([['package.json', JSON.stringify({ dependencies: { express: '5.0.0', mysql2: '3.0.0' } })]]);
  assert.deepEqual([express.line, express.proven, express.unproven], ['MySQL', false, ['no .NET, React or Next.js project found']]);
  // .NET Framework 4.x has no playbook either: only net5.0 and later is read as .NET.
  assert.equal(parse([['Old/Old.csproj', csproj('net48', [])]]).proven, false);
});

test('not proven: a database with no playbook (MongoDB, Oracle, Cosmos DB) is named once; the line does not name it', () => {
  const mongo = parse([
    ['web/package.json', JSON.stringify({ dependencies: { react: '19.0.0', mongoose: '8.0.0' } })],
    ['api/package.json', JSON.stringify({ dependencies: { mongodb: '6.0.0' } })],
    ['compose.yaml', 'services:\n  db:\n    image: mongo:7\n'],
  ]);
  assert.deepEqual([mongo.line, mongo.proven, mongo.unproven, mongo.databases], ['React 19', false, ['database: MongoDB'], []]);
  const prisma = parse([
    ['package.json', JSON.stringify({ dependencies: { next: '15.0.0', react: '19.0.0', '@prisma/client': '6.0.0' } })],
    ['prisma/schema.prisma', 'datasource db {\n  provider = "mongodb"\n  url = env("DATABASE_URL")\n}\n'],
  ]);
  assert.deepEqual(prisma.unproven, ['database: MongoDB']);
  const dotnet = parse([
    ['Api/Api.csproj', csproj('net8.0', [['Microsoft.EntityFrameworkCore.SqlServer', '8.0.0'], ['Oracle.EntityFrameworkCore', '8.21.0'], ['Microsoft.Azure.Cosmos', '3.40.0']])],
  ]);
  assert.deepEqual([dotnet.line, dotnet.proven, dotnet.unproven], ['.NET 8 · EF Core 8 · SQL Server', false, ['database: Oracle', 'database: Cosmos DB']]);
});

test('the command line ends with proven or not proven; --json carries both new fields', () => {
  const script = fileURLToPath(new URL('../scripts/stack.mjs', import.meta.url));
  const run = (...a) => spawnSync(process.execPath, [script, ...a], { encoding: 'utf8', windowsHide: true, env: process.env });
  const proven = repoWith({ 'package.json': JSON.stringify({ dependencies: { react: '18.3.1' } }) }).repo;
  assert.equal(run('--repo', proven).stdout, 'Stack: React 18 · proven\n');
  const goOnly = repoWith({ 'go.mod': 'module example.com/app\n', 'main.go': 'package main\n' }).repo;
  const r = run('--repo', goOnly);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'Stack: no known stack files · not proven — the first task finds and tries the test and build commands\n');
  const json = JSON.parse(run('--repo', goOnly, '--json').stdout);
  assert.deepEqual([json.line, json.proven, json.unproven], ['no known stack files', false, ['no .NET, React or Next.js project found', 'language: Go (go.mod)']]);
});

// Review (2026-12-11, N8): a React page with a Python API was called proven from React alone.
test('not proven: a language with no playbook, found by its marker file anywhere in the repository; the line is unchanged', () => {
  const s = parse([
    ['web/package.json', JSON.stringify({ dependencies: { react: '19.0.0' } })],
    ['api/pyproject.toml', '[project]\nname = "api"\n'],
    ['api/requirements.txt', 'fastapi\n'],
    ['tools/go.mod', 'module tools\n'],
  ]);
  assert.deepEqual([s.line, s.proven, s.unproven], ['React 19', false, ['language: Python (api/pyproject.toml)', 'language: Go (tools/go.mod)']]);
  for (const [file, lang] of [['pom.xml', 'Java'], ['build.gradle.kts', 'Java'], ['Cargo.toml', 'Rust'], ['composer.json', 'PHP'], ['Gemfile', 'Ruby'], ['mix.exs', 'Elixir'], ['Package.swift', 'Swift'], ['setup.py', 'Python']]) {
    assert.deepEqual(parse([['package.json', JSON.stringify({ dependencies: { react: '19.0.0' } })], [`svc/${file}`, '']]).unproven, [`language: ${lang} (svc/${file})`], file);
  }
  // readStack reads those files: a tracked one turns a React repository to not proven.
  const { repo } = repoWith({ 'web/package.json': JSON.stringify({ dependencies: { react: '19.0.0' } }), 'api/pyproject.toml': '[project]\nname = "api"\n' });
  const read = readStack(repo, { fresh: true });
  assert.deepEqual([read.line, read.proven, read.unproven], ['React 19', false, ['language: Python (api/pyproject.toml)']]);
});

test('a result saved before `proven` existed is read again, not reused', () => {
  const was = process.env.SANAD_STATE_DIR;
  process.env.SANAD_STATE_DIR = path.join(root, 'state-old-cache');
  try {
    const { repo } = repoWith({ 'package.json': JSON.stringify({ dependencies: { react: '18.3.1' } }) });
    assert.equal(readStack(repo).cached, false);
    const [name] = fs.readdirSync(cacheDir());
    const file = path.join(cacheDir(), name);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    // The shape written before this change: no version, and a stack with no `proven` or `unproven`.
    const { proven: _p, unproven: _u, ...oldStack } = saved.stack;
    fs.writeFileSync(file, JSON.stringify({ repo: saved.repo, key: saved.key, stack: oldStack }));
    const again = readStack(repo);
    assert.deepEqual([again.cached, again.proven, again.unproven], [false, true, []]);
    assert.equal(readStack(repo).cached, true, 'the result saved now is reused');
    // N8: a result saved by version 2 (before other languages counted) is read again too.
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), version: 2 }));
    assert.equal(readStack(repo).cached, false, 'a version 2 result is not reused');
  } finally {
    process.env.SANAD_STATE_DIR = was;
  }
});
