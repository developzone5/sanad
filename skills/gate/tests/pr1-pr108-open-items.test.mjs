// 2026-12-11 (owner, PR 1 item 11): the open items listed in the description of PR #108, fixed. Each test names the
// open item it closes. Every repository and state folder here is the test's own (temp folders; never ~/.claude).
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr1-pr108-')));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
const emptyConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, '');
process.env.GIT_CONFIG_GLOBAL = emptyConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';
// No Node copy of this machine's ~/tools folder is read: the home folder is the test's own.
process.env.USERPROFILE = root;
process.env.HOME = root;
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
// Read as a whole module: a name the old code lacks fails its own test, not the file's load.
const project = await import('../scripts/project.mjs');
const stack = await import('../scripts/stack.mjs');
const plugin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const text = (rel) => fs.readFileSync(path.join(plugin, rel), 'utf8');

const ci = (yaml, platform = 'linux') => project.ciCommands(['.github/workflows/ci.yml'], () => yaml, platform);
const steps = (...lines) => ['name: ci', 'on: [push]', 'jobs:', '  check:', '    runs-on: ubuntu-latest', '    steps:', ...lines].join('\n');

test('pr108 open item 1: a folded block (run: >) is folded the YAML way; a literal block (|) is unchanged', () => {
  // `npm test` / `&& npm run build` folds to one line with &&: never a candidate.
  assert.deepEqual(ci(steps('      - name: Both', '        run: >', '          npm test', '          && npm run build')), []);
  assert.deepEqual(ci(steps('      - name: Slow', '        run: >-', '          dotnet test', '          --filter Category!=Slow')).map((c) => c.command), ['dotnet test --filter Category!=Slow']);
  // A blank line ends a paragraph; a line indented deeper stays its own line.
  assert.deepEqual(ci(steps('      - run: >', '          npm test', '', '          npm run build', '            --verbose', '          cargo build')).map((c) => c.command), ['npm test', 'npm run build', 'cargo build']);
  assert.deepEqual(project.foldedLines(['  a', '  b', '', '  c', '    d', '  e']), ['a b', 'c', 'd', 'e']);
  // `|`: each line is its own command, as before.
  assert.deepEqual(ci(steps('      - run: |', '          npm test', '          && npm run build')).map((c) => c.command), ['npm test']);
});

test('pr108 open item 2: a quoted value is what is between its quotes; only a bare value loses its # comment', () => {
  assert.equal(typeof project.yamlScalar, 'function', 'yamlScalar is exported for this test');
  assert.equal(project.yamlScalar('"web #1"'), 'web #1');
  assert.equal(project.yamlScalar("'it''s here' # note"), "it's here");
  assert.equal(project.yamlScalar('"say \\"hi\\"" # note'), 'say "hi"');
  assert.equal(project.yamlScalar('web # the page'), 'web');
  assert.equal(project.yamlScalar('npm test#1'), 'npm test#1');
  assert.equal(project.yamlScalar('# only a comment'), '');
  const yaml = steps(
    '      - name: "Unit #1"', '        working-directory: "web #1"', '        run: npm test',
    "      - name: 'Build it'", "        working-directory: 'it''s'", '        run: "npm run build" # the build',
    '      - name: Bare', '        working-directory: api # the server', '        run: go test ./... # all',
  );
  assert.deepEqual(ci(yaml), [
    { kind: 'test', command: "cd 'web #1' && npm test", from: '.github/workflows/ci.yml job check step "Unit #1" (working-directory web #1)' },
    { kind: 'build', command: "cd 'it'\\''s' && npm run build", from: '.github/workflows/ci.yml job check step "Build it" (working-directory it\'s)' },
    { kind: 'test', command: 'cd api && go test ./...', from: '.github/workflows/ci.yml job check step "Bare" (working-directory api)' },
  ]);
  const gl = ['unit:', '  script:', '    - npm test # unit', '    - "npm run build"'].join('\n');
  assert.deepEqual(project.ciCommands(['.gitlab-ci.yml'], () => gl, 'linux').map((c) => c.command), ['npm test', 'npm run build']);
});

test('pr108 open item 3: on Windows a root 100%.csproj still gives plain dotnet test and build; a nested one gives none', () => {
  const cands = (name, platform) => { const c = project.commandCandidates([name], () => '', platform); return [...c.test, ...c.build].map((x) => x.command); };
  assert.deepEqual(cands('100%.csproj', 'win32'), ['dotnet test', 'dotnet build']);
  assert.deepEqual(cands('100%.csproj', 'linux'), ['dotnet test', 'dotnet build']);
  assert.deepEqual(cands('src/100%.csproj', 'win32'), []);
  assert.deepEqual(cands('src/100%.csproj', 'linux'), ['dotnet test src/100%.csproj', 'dotnet build src/100%.csproj'], 'sh needs no quotes for %');
});

test('pr108 open item 4: stopTree says what really happened; a failed taskkill falls back to stopping the command only', () => {
  assert.equal(typeof project.stopTree, 'function', 'stopTree is exported for this test');
  const child = () => { const c = { pid: 4242, killed: 0, kill() { c.killed++; } }; return c; };
  let calls = [];
  const run = (status, error) => (file, args) => { calls.push([path.basename(file), ...args]); return { status, error }; };
  let c = child();
  assert.equal(project.stopTree(c, { platform: 'win32', run: run(0) }), 'the command and its process tree were stopped');
  assert.deepEqual(calls, [['taskkill.exe', '/T', '/F', '/PID', '4242']]);
  assert.equal(c.killed, 0);
  c = child();
  assert.equal(project.stopTree(c, { platform: 'win32', run: run(128) }), 'taskkill failed (exit 128): only the command was asked to stop; its child processes may still run');
  assert.equal(c.killed, 1, 'the command itself is asked to stop');
  c = child();
  assert.match(project.stopTree(c, { platform: 'win32', run: run(null, Object.assign(new Error('x'), { code: 'ENOENT' })) }), /^taskkill failed \(exit ENOENT\): only the command was asked to stop/);
  c = child();
  const killed = [];
  assert.equal(project.stopTree(c, { platform: 'linux', kill: (pid, sig) => killed.push([pid, sig]) }), 'the command and its process group were stopped');
  assert.deepEqual(killed, [[-4242, 'SIGKILL']]);
  c = child();
  assert.equal(project.stopTree(c, { platform: 'linux', kill: () => { throw Object.assign(new Error('gone'), { code: 'ESRCH' }); } }), 'its process group could not be stopped (ESRCH): only the command was asked to stop; its child processes may still run');
  assert.equal(c.killed, 1);
});

function repoAt(dir, files = { 'a.txt': 'a' }) {
  fs.mkdirSync(dir, { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const [n, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, n)), { recursive: true }); fs.writeFileSync(path.join(dir, n), t); }
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'core.autocrlf', 'false');
  git('add', '-A'); git('commit', '-qm', 'base');
  return dir;
}
const legacyFile = (repo) => project.recordFile(crypto.createHash('sha1').update(project.repoKey(repo).common.toLowerCase()).digest('hex').slice(0, 16));

test('pr108 open item 5: an old record under the lower-case key is taken over by the same clone only', { skip: process.platform === 'win32' && 'Windows keys were always lower case' }, () => {
  const twins = path.join(root, 'Twins');
  const upper = path.join(twins, 'App');
  fs.mkdirSync(upper, { recursive: true });
  // A second clone at a path that differs only by case needs a file system that keeps case apart (Linux).
  const caseApart = !fs.existsSync(path.join(twins, 'app'));
  const lower = caseApart ? repoAt(path.join(twins, 'app')) : '';
  repoAt(upper);
  const { file } = project.learn({ repo: upper });
  const old = legacyFile(upper);
  assert.notEqual(old, file, 'the path has an upper-case letter, so the old key differs');
  fs.renameSync(file, old);
  if (caseApart) {
    assert.equal(project.readProject(lower).record, null, 'another clone does not take the record');
    assert.ok(fs.existsSync(old), 'and leaves it where it was');
  }
  const p = project.readProject(upper);
  assert.ok(p.record, 'the same clone finds its old record');
  assert.equal(p.file, file);
  assert.ok(fs.existsSync(file) && !fs.existsSync(old), 'renamed to the new key');
});

test('pr108 open items 6 and 13: one list of Python markers; markers in docs, examples or CI folders do not count', () => {
  assert.deepEqual(stack.PYTHON_MARKERS, ['pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt', 'Pipfile']);
  const react = ['web/package.json', JSON.stringify({ dependencies: { react: '^19.0.0' } })];
  const proven = (...more) => stack.parse([react, ...more.map((n) => [n, ''])]).proven;
  assert.equal(proven(), true);
  assert.equal(proven('api/setup.cfg'), false, 'setup.cfg beside React is a Python API');
  assert.equal(proven('Pipfile'), false);
  assert.equal(proven('api/requirements.txt'), false);
  for (const docs of ['docs/requirements.txt', 'doc/conf/setup.py', 'examples/flask/requirements.txt', 'samples/go.mod', '.github/scripts/requirements.txt', 'website/Gemfile', 'web/docs/pyproject.toml']) {
    assert.equal(proven(docs), true, docs);
  }
  assert.ok(stack.STACK_FILE.test('api/setup.cfg') && stack.STACK_FILE.test('Pipfile'), 'their changes are read');
  // project.mjs reads the same list for its usual Python command.
  for (const marker of stack.PYTHON_MARKERS) {
    assert.deepEqual(project.commandCandidates([marker], () => '', 'linux').test.filter((c) => /pytest/.test(c.command)).map((c) => c.from).slice(-1), [`usual command for Python (${marker})`], marker);
  }
});

test('pr108 open item 7: no GitHub CLI and a check that runs only on ready PRs: the developer marks it ready to start it', () => {
  const ship = text('skills/ship/SKILL.md');
  const noGh = ship.split('\n').find((l) => l.includes('**No GitHub CLI**'));
  assert.ok(noGh, 'the paragraph is there');
  assert.ok(noGh.includes('A required check that waits, or is skipped, because the PR is a draft cannot pass while it stays a draft: say so; the developer marks the PR ready for review to start it, and does not merge until it passes on the final commit.'), 'the paragraph says what a check that runs only on ready PRs needs');
});

test('pr108 open item 12: detect names the files its runs left changed, and cleans nothing', async () => {
  const repo = repoAt(fs.mkdtempSync(path.join(root, 'left-')), {
    'package.json': JSON.stringify({ scripts: { test: 'node pass.js', build: 'node make.js' } }),
    'pass.js': 'process.exit(0);\n',
    'make.js': "const fs = require('fs'); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync('out/app.js', 'x'); fs.appendFileSync('kept.txt', 'more\\n');\n",
    'kept.txt': 'start\n',
  });
  fs.writeFileSync(path.join(repo, 'mine.txt'), 'the developer\'s own file\n');
  const out = [];
  assert.equal(await project.main(['detect', '--repo', repo], (l) => out.push(l)), 0);
  assert.match(out[0], /^PROJECT commands: test: npm test /);
  assert.deepEqual(out.filter((l) => l.startsWith('PROJECT WARNING: detect')), ['PROJECT WARNING: detect left these files changed: kept.txt, out/app.js']);
  assert.ok(fs.existsSync(path.join(repo, 'out', 'app.js')), 'nothing is cleaned up');
  const again = [];
  fs.writeFileSync(path.join(repo, 'make.js'), 'process.exit(0);\n');
  execFileSync('git', ['add', 'make.js'], { cwd: repo, windowsHide: true });
  execFileSync('git', ['commit', '-qm', 'quiet build'], { cwd: repo, windowsHide: true });
  assert.equal(await project.main(['detect', '--repo', repo], (l) => again.push(l)), 0);
  assert.equal(again.filter((l) => l.startsWith('PROJECT WARNING: detect')).length, 0, 'a run that changes nothing says nothing');
});

test('pr108 open item 14: a pipe inside quotes is part of a word; quotes count as this machine\'s shell reads them', () => {
  assert.equal(typeof project.ciRunnable, 'function', 'ciRunnable is exported for this test');
  const ok = (line, platform) => project.ciRunnable(line, platform);
  assert.equal(ok('go test -run "A|B" ./...', 'linux'), true);
  assert.equal(ok("go test -run 'A|B;C' ./...", 'linux'), true);
  assert.equal(ok('go test -run "$(whoami)"', 'linux'), false, 'a command inside double quotes still runs');
  assert.equal(ok('go test -run "`whoami`"', 'linux'), false);
  assert.equal(ok("go test -run '$(x)'", 'linux'), true, 'single quotes hold it as text');
  assert.equal(ok('go test -run "A|B', 'linux'), false, 'a quote left open');
  assert.equal(ok('go test -run "A" | tee x', 'linux'), false);
  assert.equal(ok('cd "web app" && go test -run "A|B"', 'linux'), true);
  assert.equal(ok('go test -run "A|B" ./...', 'win32'), true);
  assert.equal(ok("go test -run 'A|B' ./...", 'win32'), false, 'cmd.exe has no single quotes');
  assert.equal(ok('go test -run "A|B', 'win32'), false);
  assert.deepEqual(ci(steps('      - run: go test -run "TestA|TestB" ./...')).map((c) => c.command), ['go test -run "TestA|TestB" ./...']);
});

test('pr108 contradiction (a): an ssh check goes through the evidence helper; loop.md and remote-host.md agree', () => {
  const remote = text('skills/sanad/reference/remote-host.md');
  assert.equal(remote.includes('so its output counts as verification'), false, 'a bare ssh run is no longer called verification');
  assert.ok(remote.includes('Run each check through the evidence helper, with `ssh` as the spec\'s `executable` and `<host>`, `cd /d <path>\\<subfolder> && <command>` as its `args` ([command-evidence.md](../../gate/reference/command-evidence.md)): the helper binds the run to this task\'s folder there. A bare `ssh <host> "…"` is a quick look, never evidence.'));
  assert.ok(fs.existsSync(path.join(plugin, 'skills', 'gate', 'reference', 'command-evidence.md')));
  assert.ok(text('skills/sanad/reference/loop.md').includes('never straight over ssh (an ssh run goes through the evidence helper: remote-host.md).'));
});

test('pr108 contradiction (b): the Codex role files follow the checklist: a missing test for a rule the change adds is a Gap', () => {
  assert.ok(/A missing test for a correctness or security rule this change adds, widens or newly exposes[^.]*is a `Gap`/.test(text('skills/sanad/reference/review-checklist.md')), 'the checklist holds the Gap rule');
  for (const role of ['codex/agents/sanad-reviewer.toml', 'codex/agents/sanad-risk-reviewer.toml']) {
    const t = text(role);
    assert.equal(/Never a note \([^)]*\): a missing test/.test(t), false, `${role} no longer says a missing test is never a note`);
    assert.ok(t.includes('Never a note (Blocker, Bug, Gap or Question): a file not in the change, or behavior the ticket asks for. A missing test is an `EXTRA TEST` line, except a missing test for a correctness or security rule this change adds, widens or newly exposes, which is a `Gap` (review-checklist.md). The exception wins: a place the places search found with the ticket\'s fault.'), role);
  }
  assert.equal(/\(a\s*\/\/\s*missing test, a file outside the change, behavior the ticket asks for are not notes\)/.test(text('skills/gate/scripts/review-brief.mjs')), false, 'the review-brief comment says the same');
});
