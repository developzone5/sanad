// 2026-11-30 (owner, part D task 2): Sanad knows the project. One run per repository learns the sides and their test
// commands, the package installs, the base branch, the pinned Node, the known timeouts, the test accounts (asked once)
// and the values shown in more than one place; every work tree of the clone reads the same record; start prints it.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'project-')));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
const emptyConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, '');
process.env.GIT_CONFIG_GLOBAL = emptyConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';
// No Node copy of this machine's ~/tools folder is read: the home folder is the test's own.
process.env.USERPROFILE = root;
process.env.HOME = root;
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const { learn, readProject, projectLines, main, commandCandidates, ciCommands, shellQuote, canonicalPath } = await import('../scripts/project.mjs');

const ROLE_TYPE = "export type Role = 'Admin' | 'Teacher' | 'Student';\nexport type Sort = 'title' | 'code' | 'status';\n";
function fixture() {
  const repo = fs.mkdtempSync(path.join(root, 'repo-'));
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const files = {
    'web/package.json': JSON.stringify({ scripts: { test: 'vitest run' }, devDependencies: { vitest: '^3.0.0' } }),
    'web/package-lock.json': '{"lockfileVersion":3,"packages":{}}',
    'web/.nvmrc': 'v20.20.2\n',
    'web/src/types/role.ts': ROLE_TYPE,
    'web/src/Topbar.tsx': "const a = role === 'Admin' ? 'x' : role === 'Teacher' ? 'y' : 'z'; const s = ['title', 'code'];\n",
    'web/src/Settings.tsx': "const labels = { Admin: 'a', Teacher: 't' }; if (r === 'Admin' || r === 'Student') {}\nconst s = ['title', 'code'];\n",
    'api/Api.sln': '',
    'api/Api.Tests/Api.Tests.csproj': '<Project><ItemGroup><PackageReference Include="Microsoft.NET.Test.Sdk" /><PackageReference Include="xunit" /></ItemGroup></Project>\n',
    // A .NET project names its framework: the fixture's stack is proven (stack.mjs), so it asks for no commands.
    'api/Api/Api.csproj': '<Project><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>\n',
  };
  for (const [n, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(repo, n)), { recursive: true }); fs.writeFileSync(path.join(repo, n), t); }
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'core.autocrlf', 'false');
  git('config', 'sanad.integration', 'staging');
  git('add', '-A'); git('commit', '-qm', 'base');
  return { repo, git };
}

test('learn finds each side with its folder and test command, the installs, the base, the pinned Node and the shared values', () => {
  const { repo } = fixture();
  const { record, file } = learn({ repo, set: { 'node.local': 'C:/tools/node-v20.20.2/node.exe' } });
  assert.ok(fs.existsSync(file));
  assert.equal(record.base, 'staging');
  assert.deepEqual(record.sides.map((s) => [s.name, s.cwd, s.test, s.server]), [
    ['page', 'web', 'C:/tools/node-v20.20.2/node.exe node_modules/vitest/vitest.mjs run', false],
    ['server', 'api', 'dotnet test Api.Tests/Api.Tests.csproj', true],
  ]);
  assert.deepEqual(record.installs, [{ dir: 'web', command: 'npm ci' }]);
  assert.equal(record.node.version, '20.20.2');
  assert.equal(record.node.from, 'web/.nvmrc');
  assert.deepEqual(record.sharedValues.map((v) => [v.name, v.shownIn]), [['Role', ['web/src/Settings.tsx', 'web/src/Topbar.tsx']]], 'a list of plain lower-case words is not a shown value');
});

test('every work tree of the clone reads the same record; a changed source file makes it old', () => {
  const { repo, git } = fixture();
  learn({ repo });
  const tree = path.join(root, 'tree-' + path.basename(repo));
  git('worktree', 'add', '-q', '-b', 'other', tree);
  const p = readProject(tree);
  assert.ok(p.record, 'the second work tree finds the record');
  assert.deepEqual(p.old, []);
  assert.match(projectLines(p)[0], /^PROJECT: record of \d{4}-\d\d-\d\d \(/);
  assert.ok(projectLines(p).some((l) => l.startsWith('PROJECT side page ') && l.includes('--cwd ') && l.includes(path.basename(tree) + '/web')), 'the side folder is printed in full, inside the asking work tree');
  fs.writeFileSync(path.join(tree, 'web', 'package.json'), JSON.stringify({ scripts: { test: 'jest' }, devDependencies: { jest: '^29' } }));
  const later = readProject(tree);
  assert.deepEqual(later.old, ['web/package.json']);
  assert.match(projectLines(later)[0], /OLD, these changed since: web\/package\.json; learn again: node .*project\.mjs learn --repo /);
});

test('the test accounts are asked once: no words, an ASK line; the owner\'s words are kept by a later learn', () => {
  const { repo } = fixture();
  learn({ repo });
  // 2026-12-12 (PR 2 item 5, D5): the question goes with the plan, at the plan stop.
  assert.ok(projectLines(readProject(repo)).some((l) => /^ASK the owner once, at the plan stop, in the plan message \(never in the middle of the task\): where are the browser check's test accounts\?/.test(l)));
  learn({ repo, accounts: 'docs/test-accounts.md, admin and student' });
  learn({ repo });
  const lines = projectLines(readProject(repo));
  assert.ok(lines.includes('PROJECT test accounts: docs/test-accounts.md, admin and student'), lines.join('\n'));
  assert.ok(!lines.some((l) => l.startsWith('ASK')));
});

test('known timeouts come from the timeout reruns of past tasks of the same clone only', () => {
  const { repo } = fixture();
  const other = fixture().repo;
  const mk = (name, target, spec) => {
    const notes = path.join(root, name);
    fs.mkdirSync(path.join(notes, 'specs'), { recursive: true });
    fs.writeFileSync(path.join(notes, 'specs', 'suite-rerun-timeouts.json'), JSON.stringify({ executable: 'node', args: ['node_modules/vitest/vitest.mjs', 'run', spec, '--testTimeout=60000'] }));
    fs.mkdirSync(path.join(process.env.SANAD_STATE_DIR, 'sanad-task'), { recursive: true });
    fs.writeFileSync(path.join(process.env.SANAD_STATE_DIR, 'sanad-task', name + '.json'), JSON.stringify({ repo: target, notes }));
  };
  mk('t-mine-1', repo, 'src/slow.test.ts');
  mk('t-mine-2', repo, 'src/slow.test.ts');
  mk('t-other', other, 'src/theirs.test.ts');
  const { record } = learn({ repo });
  assert.deepEqual(record.knownTimeouts, [{ file: 'src/slow.test.ts', times: 2 }]);
});

test('no record: start-time lines say to learn it; the command line prints the record and refuses an unknown option', () => {
  const { repo } = fixture();
  assert.match(projectLines(readProject(repo))[0], /^PROJECT: no record for this repository yet — run it once: node .*project\.mjs learn --repo /);
  const out = [];
  assert.equal(main(['learn', '--repo', repo], (l) => out.push(l)), 0);
  assert.match(out[0], /^PROJECT: record of /);
  assert.equal(main(['learn', '--repo', repo, '--set', 'color=red'], () => {}), 2);
});

// Review (2026-11-30, both reviewers): copying every side of the record made a page-only fix prove the server too,
// with whole-suite commands. The record's sides are printed as ready start lines for the side the change touches.
test('sanad.mjs start prints the record, with a ready start line per side, and adds no side to the task by itself', async () => {
  const { repo } = fixture();
  learn({ repo });
  const { main: sanad } = await import('../scripts/sanad.mjs');
  const notes = path.join(root, 'notes-' + path.basename(repo));
  const out = [];
  assert.equal(await sanad(['start', '--repo', repo, '--notes', notes], (l) => out.push(l)), 0);
  const task = JSON.parse(fs.readFileSync(path.join(notes, 'task.json'), 'utf8'));
  assert.deepEqual(task.sides, [], 'no side the change may not touch');
  assert.ok(out.some((l) => /^PROJECT: record of /.test(l)), out.join('\n'));
  assert.ok(out.includes('PROJECT stack: proven (.NET 9 · tests: xUnit, Vitest)'), 'every task start says whether the stack is proven');
  const fw = (p) => p.replace(/\\/g, '/');
  const page = out.find((l) => l.startsWith('PROJECT side page '));
  assert.ok(page.includes(`start --repo ${fw(repo)} --notes ${fw(notes)} --side page --cwd ${fw(path.join(repo, 'web'))} -- node node_modules/vitest/vitest.mjs run <the changed test files>`), page);
  assert.match(out.find((l) => l.startsWith('PROJECT side server ')), / --side server --cwd \S+\/api --server -- dotnet test Api\.Tests\/Api\.Tests\.csproj <the changed test files>$/);
});

test('the learned test command keeps the package\'s own test options; a script that is not one runner call runs through npm', () => {
  const { repo, git } = fixture();
  fs.writeFileSync(path.join(repo, 'web', 'package.json'), JSON.stringify({ scripts: { test: 'vitest run --config vitest.integration.ts' }, devDependencies: { vitest: '^3' } }));
  git('commit', '-qam', 'own config');
  assert.deepEqual(learn({ repo }).record.sides[0].command, ['node', 'node_modules/vitest/vitest.mjs', 'run', '--config', 'vitest.integration.ts']);
  fs.writeFileSync(path.join(repo, 'web', 'package.json'), JSON.stringify({ scripts: { test: 'tsc && vitest run' }, devDependencies: { vitest: '^3' } }));
  git('commit', '-qam', 'two steps');
  assert.deepEqual(learn({ repo }).record.sides[0].command, ['npm', 'test', '--']);
});

test('a pinned Node with no copy here is said, never silent; a base from origin HEAD says how Sanad reads it', () => {
  const { repo, git } = fixture();
  git('config', '--unset', 'sanad.integration');
  git('update-ref', 'refs/remotes/origin/develop', 'HEAD');
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/develop');
  learn({ repo });
  const lines = projectLines(readProject(repo));
  assert.ok(lines.some((l) => /^PROJECT WARNING: Node 20\.20\.2 is pinned but no copy of it was found here: the side commands run the PATH's node/.test(l)), lines.join('\n'));
  assert.ok(lines.some((l) => /^PROJECT base: develop \(from origin HEAD; Sanad's checks read git config sanad\.integration, which is not set: git -C \S+ config sanad\.integration develop\)$/.test(l)), lines.join('\n'));
});

// 2026-12-11 (owner: "On the first task in a repo say whether its stack is proven or not." Then: "Do not ask the
// developer first. Sanad finds the test command and the build command by itself, in this order: the project's own
// files; the project's own GitHub workflow or other CI file; then the usual commands of that language. It runs what it
// found once to see that it works. It asks the developer only when all three fail, and then once. Save what it found
// per machine, and say in one line which commands it uses and where it found them.")
// The fixtures' commands are npm scripts that run node files, so they run the same under cmd.exe and sh. The CI lines
// name npm: only a known test or build tool is run from a CI file (review N3).
const PKG = JSON.stringify({ scripts: { 'test:fail': 'node fail.js', 'test:ok': 'node pass.js', 'test:hang': 'node hang.js', 'build:ok': 'node pass.js', 'build:fail': 'node fail.js' } });
const NODE_SCRIPTS = {
  'pass.js': 'process.exit(0);\n',
  'fail.js': 'process.exit(1);\n',
  // Starts a child of its own, then never ends: a timeout must stop both.
  'hang.js': "const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });\nrequire('fs').writeFileSync('hang.pid', String(c.pid));\nsetInterval(() => {}, 1000);\n",
};
function repoFrom(files) {
  const repo = fs.mkdtempSync(path.join(root, 'cmd-'));
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const [n, t] of Object.entries({ ...NODE_SCRIPTS, ...files })) { fs.mkdirSync(path.dirname(path.join(repo, n)), { recursive: true }); fs.writeFileSync(path.join(repo, n), t); }
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'core.autocrlf', 'false');
  git('add', '-A'); git('commit', '-qm', 'base');
  return repo;
}
const workflow = (steps) => `name: ci\non: [push]\njobs:\n  check:\n    runs-on: ubuntu-latest\n    steps:\n${steps.map(([name, run]) => `      - name: ${name}\n        run: ${run}\n`).join('')}`;
const RUN_LINE = /^RUN once, before the task's code \(do not ask the owner\): node .*project\.mjs detect --repo \S+$/;

test('a proven stack is said at every start, before the first record too, with no command to find', () => {
  const { repo } = fixture();
  const first = projectLines(readProject(repo));
  assert.match(first[0], /^PROJECT: no record for this repository yet/);
  assert.equal(first[1], 'PROJECT stack: proven (.NET 9 · tests: xUnit, Vitest)');
  learn({ repo });
  const later = projectLines(readProject(repo));
  assert.equal(later[1], 'PROJECT stack: proven (.NET 9 · tests: xUnit, Vitest)', later.join('\n'));
  assert.ok(!later.some((l) => RUN_LINE.test(l)));
});

test('a stack that is not proven, with nothing saved: a RUN line for detect, not a question, before and after the first record', () => {
  const repo = repoFrom({ 'go.mod': 'module example.com/app\n' });
  const lines = projectLines(readProject(repo));
  assert.equal(lines.length, 2, lines.join('\n'));
  assert.match(lines[0], /^PROJECT: no record for this repository yet — run it once: node .*project\.mjs learn --repo /);
  assert.match(lines[1], RUN_LINE);
  learn({ repo });
  assert.ok(projectLines(readProject(repo)).some((l) => RUN_LINE.test(l)));
  assert.ok(!projectLines(readProject(repo)).some((l) => /^ASK the owner once\b.*no working/.test(l)));
});

test('candidates: the project\'s own files first, then its CI file, then the usual command; no command twice', () => {
  const files = {
    'package.json': JSON.stringify({ scripts: { test: 'node pass.js', build: 'node pass.js' } }),
    'pnpm-lock.yaml': '',
    Makefile: 'VAR := 1\ntest:\n\tnode pass.js\nbuild: deps\n\tnode pass.js\n',
    '.github/workflows/ci.yml': workflow([['Install', 'pnpm install'], ['Unit tests', 'pnpm run ci:test'], ['Again', 'pnpm test'], ['Build it', 'pnpm run ci:build']]),
    'go.mod': 'module example.com/app\n',
    'pom.xml': '<project/>', mvnw: '', 'mvnw.cmd': '',
  };
  const read = (n) => files[n] || '';
  const linux = commandCandidates(Object.keys(files), read, 'linux');
  assert.deepEqual(linux.test, [
    { command: 'pnpm test', from: 'package.json scripts.test' },
    { command: 'make test', from: 'Makefile target test' },
    { command: 'pnpm run ci:test', from: '.github/workflows/ci.yml job check step "Unit tests"' },
    { command: 'npm test', from: 'usual command for Node.js (package.json)' },
    { command: './mvnw -B test', from: 'usual command for Java with Maven (pom.xml)' },
    { command: 'go test ./...', from: 'usual command for Go (go.mod)' },
  ]);
  assert.deepEqual(linux.build.map((c) => c.command), ['pnpm run build', 'make build', 'pnpm run ci:build', './mvnw -B package -DskipTests', 'go build ./...']);
  assert.equal(commandCandidates(Object.keys(files), read, 'win32').test[4].command, 'mvnw.cmd -B test', 'the wrapper of this machine\'s shell');
  // npm init's own failing test script names no command.
  const bare = commandCandidates(['package.json'], () => JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }), 'linux');
  assert.deepEqual(bare.test, [{ command: 'npm test', from: 'usual command for Node.js (package.json)' }]);
});

test('CI files: run: | blocks, joined lines and GitLab script lists give the test and build lines; set-up steps do not', () => {
  const gh = [
    'name: ci', 'on: [push]', 'jobs:', '  unit:', '    runs-on: ubuntu-latest', '    steps:',
    '      - uses: actions/checkout@v4',
    '      - name: Set up', '        run: npm ci',
    '      - name: Test and build', '        run: |',
    '          echo "start"',
    '          dotnet build --configuration Release \\',
    '            --no-restore',
    '          dotnet test --no-build --filter "Category=Unit"',
    '          dotnet test ${{ matrix.project }}',
    '          rm -rf build',
    // N3: only a known test or build tool, with at most one `cd <folder> &&` before it, and nothing chained after.
    '          git branch -D test',
    '          node run-tests.js test',
    '          npm test | tee out.log',
    '          npm test; rm -rf x',
    '          make test || true',
    '          npm test > out.txt',
    '          npm test && rm -rf dist',
    '          cd web && npm test && rm -rf dist',
    '          npm test $(git ls-files)',
    '          cd web && npm test',
    '',
    '      - run: "cargo test --all"',
    '  web:', '    steps:', '      - name: Lint', '        run: npm run lint',
  ].join('\n');
  const gl = ['stages: [test]', 'unit:', '  stage: test', '  script:', '    - npm ci', '    - npm run test:unit', '    - npm run build'].join('\n');
  const files = { '.github/workflows/ci.yaml': gh, '.gitlab-ci.yml': gl };
  assert.deepEqual(ciCommands(Object.keys(files), (n) => files[n]), [
    { kind: 'build', command: 'dotnet build --configuration Release --no-restore', from: '.github/workflows/ci.yaml job unit step "Test and build"' },
    { kind: 'test', command: 'dotnet test --no-build --filter "Category=Unit"', from: '.github/workflows/ci.yaml job unit step "Test and build"' },
    { kind: 'test', command: 'cd web && npm test', from: '.github/workflows/ci.yaml job unit step "Test and build"' },
    { kind: 'test', command: 'cargo test --all', from: '.github/workflows/ci.yaml job unit' },
    { kind: 'test', command: 'npm run test:unit', from: '.gitlab-ci.yml job unit' },
    { kind: 'build', command: 'npm run build', from: '.gitlab-ci.yml job unit' },
  ]);
});

test('CI files: a test runner run by name (vitest, jest, mocha, phpunit) is a test line (re-check 2026-12-11, Codex)', () => {
  const gh = ['jobs:', '  unit:', '    steps:', '      - run: vitest run', '      - run: jest --ci', '      - run: mocha test', '      - run: phpunit --testdox'].join('\n');
  const files = { '.github/workflows/ci.yml': gh };
  assert.deepEqual(ciCommands(Object.keys(files), (n) => files[n]).map((c) => c.command), ['vitest run', 'jest --ci', 'mocha test', 'phpunit --testdox']);
});

// Review (2026-12-11, N4): a GitHub step that runs in a folder of its own is tried in that folder.
test('CI files: a step\'s or job\'s working-directory becomes a cd before the command, quoted for this machine\'s shell', () => {
  const gh = [
    'name: ci', 'on: [push]', 'jobs:',
    '  api:', '    runs-on: ubuntu-latest', '    defaults:', '      run:', '        working-directory: api', '    steps:',
    '      - run: go test ./...',
    '      - name: Web', '        working-directory: web app', '        run: npm test',
    '      - name: Matrix', '        working-directory: ${{ matrix.dir }}', '        run: npm run build',
    '  plain:', '    steps:', '      - run: cargo build',
  ].join('\n');
  const files = { '.github/workflows/ci.yml': gh };
  const expected = (q) => [
    { kind: 'test', command: 'cd api && go test ./...', from: '.github/workflows/ci.yml job api (working-directory api)' },
    { kind: 'test', command: `cd ${q} && npm test`, from: '.github/workflows/ci.yml job api step "Web" (working-directory web app)' },
    { kind: 'build', command: 'cargo build', from: '.github/workflows/ci.yml job plain' },
  ];
  assert.deepEqual(ciCommands(Object.keys(files), (n) => files[n], 'linux'), expected("'web app'"));
  assert.deepEqual(ciCommands(Object.keys(files), (n) => files[n], 'win32'), expected('"web app"'));
});

test('detect: a step with a working-directory runs in that folder', async () => {
  const repo = repoFrom({
    'api/package.json': JSON.stringify({ scripts: { 'test:ok': 'node ../pass.js' } }),
    '.github/workflows/ci.yml': 'name: ci\non: [push]\njobs:\n  api:\n    steps:\n      - name: Unit\n        working-directory: api\n        run: npm run test:ok\n',
  });
  const out = [];
  assert.equal(await main(['detect', '--repo', repo], (l) => out.push(l)), 0);
  assert.match(out[0], /^PROJECT commands: test: cd api && npm run test:ok \(from \.github\/workflows\/ci\.yml job api step "Unit" \(working-directory api\)\) · build: none works/);
});

// Review (2026-12-11, N5): a solution name with a shell character is quoted for the shell that runs it.
test('a file name in a command is quoted for this machine\'s shell; a name cmd.exe cannot hold gives no command', () => {
  const sln = (name, platform) => commandCandidates([name], () => '', platform).test.map((c) => c.command);
  assert.deepEqual(sln('App$Tier.sln', 'linux'), ["dotnet test 'App$Tier.sln'"]);
  assert.deepEqual(sln('src/`x`.sln', 'linux'), ["dotnet test 'src/`x`.sln'"]);
  assert.deepEqual(sln("it's.sln", 'linux'), ["dotnet test 'it'\\''s.sln'"]);
  assert.deepEqual(sln('App$Tier.sln', 'win32'), ['dotnet test "App$Tier.sln"']);
  assert.deepEqual(sln('100%.sln', 'win32'), []);
  assert.deepEqual(sln('src/App.sln', 'linux'), ['dotnet test src/App.sln']);
  assert.equal(shellQuote('a b', 'linux'), "'a b'");
  assert.equal(shellQuote('a"b', 'win32'), null);
});

// Review (2026-12-11, N7): only Windows folders ignore case; two Linux clones that differ by case keep two records.
test('the record key folds case on Windows only', () => {
  const dir = path.join(root, 'Mixed', 'Case');
  assert.ok(canonicalPath(dir, 'linux').endsWith('/Mixed/Case'));
  assert.ok(canonicalPath(dir, 'darwin').endsWith('/Mixed/Case'));
  assert.ok(canonicalPath(dir, 'win32').endsWith('/mixed/case'));
});

// Review (2026-12-11, N3): a CI cleanup step that names "test" deleted a branch.
test('detect: a CI line that is not a known test or build tool is never run', async () => {
  const repo = repoFrom({ 'package.json': PKG, '.github/workflows/ci.yml': workflow([['Clean', 'git branch -D test'], ['Unit', 'npm run test:ok'], ['Build', 'npm run build:ok']]) });
  execFileSync('git', ['branch', 'test'], { cwd: repo, windowsHide: true, stdio: 'ignore' });
  const out = [];
  assert.equal(await main(['detect', '--repo', repo], (l) => out.push(l)), 0);
  assert.match(out[0], /^PROJECT commands: test: npm run test:ok /);
  assert.equal(execFileSync('git', ['branch', '--list', 'test'], { cwd: repo, encoding: 'utf8', windowsHide: true }).trim(), 'test', 'the branch is still there');
});

test('detect: a failing candidate falls through to the next; one line names each command and its source; saved and kept by learn', async () => {
  const repo = repoFrom({ 'package.json': PKG, '.github/workflows/ci.yml': workflow([['First', 'npm run test:fail'], ['Second', 'npm run test:ok'], ['Build', 'npm run build:ok']]) });
  const out = [];
  assert.equal(await main(['detect', '--repo', repo], (l) => out.push(l)), 0);
  assert.deepEqual(out, ['PROJECT commands: test: npm run test:ok (from .github/workflows/ci.yml job check step "Second") · build: npm run build:ok (from .github/workflows/ci.yml job check step "Build")']);
  const saved = readProject(repo).record.commands;
  assert.deepEqual([saved.test, saved.testFrom, saved.build, saved.asked], ['npm run test:ok', '.github/workflows/ci.yml job check step "Second"', 'npm run build:ok', []]);
  assert.match(saved.checkedAt, /^\d{4}-\d\d-\d\dT/);
  assert.ok(readProject(repo).file.startsWith(process.env.SANAD_STATE_DIR), 'the record is in this machine\'s state folder');
  learn({ repo });
  assert.equal(readProject(repo).record.commands.test, 'npm run test:ok', 'a later learn keeps them');
  assert.ok(projectLines(readProject(repo)).includes('PROJECT stack: not proven (no known stack files) — commands: test: npm run test:ok (from .github/workflows/ci.yml job check step "Second") · build: npm run build:ok (from .github/workflows/ci.yml job check step "Build")'));
});

test('detect: when every candidate fails it asks once, never again; the owner\'s answer is saved and not tried again', async () => {
  const repo = repoFrom({ 'package.json': PKG, '.github/workflows/ci.yml': workflow([['Unit', 'npm run test:fail'], ['Build', 'npm run build:fail']]) });
  const first = [];
  assert.equal(await main(['detect', '--repo', repo], (l) => first.push(l)), 0);
  assert.equal(first.length, 2, first.join('\n'));
  assert.match(first[0], /^PROJECT commands: test: none works \(log: .*-detect\.log\) · build: none works \(log: .*-detect\.log\)$/);
  assert.match(first[1], /^ASK the owner once, at the plan stop, in the plan message \(never in the middle of the task\): no working test or build command was found \(tried: npm run test:fail from \.github\/workflows\/ci\.yml job check step "Unit"; npm test from usual command for Node\.js \(package\.json\); npm run build:fail from \.github\/workflows\/ci\.yml job check step "Build"; log: .*\)\. Then: node .*project\.mjs learn --repo \S+ --set test="<test command>" --set build="<build command>"$/);
  const log = /log: (.*?-detect\.log)/.exec(first[0])[1];
  assert.match(fs.readFileSync(log, 'utf8'), /\$ npm run test:fail[\s\S]*exit 1/);
  assert.deepEqual(readProject(repo).record.commands.asked, ['build', 'test']);
  assert.equal(projectLines(readProject(repo))[1], 'PROJECT stack: not proven — no working commands found; the owner was asked (build, test)');
  const again = [];
  assert.equal(await main(['detect', '--repo', repo], (l) => again.push(l)), 0);
  assert.equal(again.length, 1, 'asked once: never again');
  assert.equal(main(['learn', '--repo', repo, '--set', 'test=node pass.js --owner'], () => {}), 0);
  assert.deepEqual([readProject(repo).record.commands.test, readProject(repo).record.commands.testFrom], ['node pass.js --owner', 'the owner']);
  const third = [];
  assert.equal(await main(['detect', '--repo', repo], (l) => third.push(l)), 0);
  assert.match(third[0], /^PROJECT commands: test: node pass\.js --owner \(from the owner\) · build: none works/);
  assert.equal(third.length, 1, 'build was asked before: not asked again');
  assert.doesNotMatch(fs.readFileSync(log, 'utf8'), /test:fail/, 'the owner\'s command is not tried again, nor replaced');
  assert.equal(main(['learn', '--repo', repo, '--set', 'test='], () => {}), 2, 'an empty command is refused');
  assert.equal(main(['learn', '--repo', repo, '--set', 'build=   '], () => {}), 2, 'a blank command is refused');
  assert.equal(main(['detect', '--repo', repo, '--timeout-min', '0'], () => {}), 2, 'a wrong call');
});

test('detect: a command that runs past the time limit is stopped with what it started, and the next one is tried', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  const repo = repoFrom({ 'package.json': PKG, '.github/workflows/ci.yml': workflow([['Hangs', 'npm run test:hang'], ['Works', 'npm run test:ok'], ['Build', 'npm run build:ok']]) });
  const out = [];
  const started = Date.now();
  assert.equal(await main(['detect', '--repo', repo, '--timeout-min', '0.1'], (l) => out.push(l)), 0);
  const took = Date.now() - started;
  assert.ok(took < 60000, `the run did not wait for the hanging command: TIME LIMIT: ${took} ms > 60000 ms`);
  assert.match(out[0], /^PROJECT commands: test: npm run test:ok \(from .*step "Works"\)/);
  const pid = Number(fs.readFileSync(path.join(repo, 'hang.pid'), 'utf8'));
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  for (let i = 0; i < 50 && alive(); i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(alive(), false, 'the hanging command\'s own child is stopped too');
  const { file } = readProject(repo);
  // Review (2026-12-11, N6): the log says exactly what was stopped, never "everything".
  const text = fs.readFileSync(path.join(path.dirname(file), path.basename(file, '.json') + '-detect.log'), 'utf8');
  const what = process.platform === 'win32' ? 'its process tree' : 'its process group';
  assert.ok(text.includes(`STOPPED after 0.1 min (timeout): the command and ${what} were stopped`), text);
  assert.doesNotMatch(text, /everything/);
});

test('a stack that cannot be read is said in one line, and the lines go on', () => {
  const lines = projectLines({ record: null, file: '', old: [], top: path.join(root, 'no-such-folder') });
  assert.equal(lines.length, 2);
  assert.match(lines[1], /^PROJECT stack: not read here \(/);
});
