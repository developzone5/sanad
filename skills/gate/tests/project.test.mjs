// 2026-11-30 (owner, part D task 2): Sanad knows the project. One run per repository learns the sides and their test
// commands, the package installs, the base branch, the pinned Node, the known timeouts, the test accounts (asked once)
// and the values shown in more than one place; every work tree of the clone reads the same record; start prints it.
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
const { learn, readProject, projectLines, main } = await import('../scripts/project.mjs');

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
    'api/Api/Api.csproj': '<Project></Project>\n',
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
  assert.ok(projectLines(readProject(repo)).some((l) => /^ASK the owner once: where are the browser check's test accounts\?/.test(l)));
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
