// 2026-12-06 (owner, part 2): "a task in a project: lint, types, format and build also run on the other PC"; "if the other
// PC does not answer, the work runs here as today, with one line that says so"; "Sanad is also for people who have one PC
// only, so a second PC is an option, never a need".
import './safe-env.mjs';
import './neutral-git-config.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { askSecondPc } from './second-pc-fixture.mjs';

const here =path.dirname(fileURLToPath(import.meta.url));
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'checks-other-pc-')));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
process.env.SANAD_CHECK_LOCK_DIR = path.join(root, 'locks');
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* the temp cleaner */ } });
const { planChecks, preReview, remoteOf, lostThere } = await import('../scripts/pre-review.mjs');

// A repo with a web package whose tools are here (fake eslint and tsc), an app package with none, a .NET folder with
// CSharpier in its tool manifest, and a docs folder.
function fixture() {
  const repo = fs.mkdtempSync(path.join(root, 'repo-'));
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (n, t) => { fs.mkdirSync(path.dirname(path.join(repo, n)), { recursive: true }); fs.writeFileSync(path.join(repo, n), t); };
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'core.autocrlf', 'false');
  write('web/package.json', '{"name":"web","devDependencies":{"eslint":"^9.0.0","typescript":"~5.9.0"}}\n');
  write('web/tsconfig.json', '{}\n');
  write('web/.gitignore', 'node_modules/\n');
  write('web/node_modules/eslint/bin/eslint.js', "console.log('eslint here');\n");
  write('web/node_modules/typescript/bin/tsc', "console.log('tsc here');\n");
  write('web/src/a.ts', 'export const a = 1;\n');
  write('web/build.js', "const bad = require('fs').readFileSync('src/a.ts', 'utf8').includes('BUILDBAD'); console.log(bad ? 'build failed' : 'built'); process.exit(bad ? 1 : 0);\n");
  write('app/package.json', '{"name":"app","devDependencies":{"eslint":"^9.0.0"}}\n');
  write('app/src/b.js', 'export const b = 1;\n');
  write('Api/.config/dotnet-tools.json', '{"tools":{"csharpier":{"version":"1.0.0","commands":["csharpier"]}}}\n');
  write('Api/Svc/A.cs', 'class A {}\n');
  write('docs/guide.md', '# Guide\n');
  git('add', '-A'); git('commit', '-qm', 'base'); git('branch', 'base');
  return { repo, git, write };
}
const REMOTE = { host: 'pc2', repo: 'C:/r/App-sanad-feat-abc123', node: 'C:/n/node.exe' };
const named = (checks, start) => checks.filter((c) => c.name.startsWith(start));

test('with a test machine set, lint, types and format run there first, also when the tools are here; this PC is the fallback of a check whose tools are here', () => {
  const { repo, write } = fixture();
  write('web/src/a.ts', 'export const a = 2;\n');
  write('app/src/b.js', 'export const b = 2;\n');
  write('Api/Svc/A.cs', 'class A { }\n');
  const { checks } = planChecks({ repo, base: 'base', node: process.execPath, remote: REMOTE });
  const [lint] = named(checks, 'lint web'), [types] = named(checks, 'types web'), [format] = named(checks, 'format Api');
  for (const c of [lint, types, format]) { assert.equal(c.cmd, 'ssh', c.name); assert.equal(c.remote, true); assert.ok(c.local, c.name + ' has a fallback here'); }
  assert.equal(lint.name, 'lint web (1 file, on pc2)');
  assert.equal(lint.local.name, 'lint web (1 file)');
  assert.equal(lint.local.cmd, process.execPath);
  assert.equal(types.name, 'types web (on pc2)');
  assert.equal(format.name, 'format Api (1 C# file, on pc2)');
  assert.equal(format.args.at(-1), String.raw`set "PATH=C:\n;%PATH%" && cd /d C:\r\App-sanad-feat-abc123\Api && dotnet tool restore --verbosity quiet && dotnet csharpier check Svc/A.cs`,
    'the clone there gets the project\'s tools first');
  assert.deepEqual(format.local.args, ['csharpier', 'check', 'Svc/A.cs']);
  assert.equal(named(checks, 'lint app')[0].local, undefined, 'no tools here: the test machine only');
  assert.notEqual(types.serial, types.local.serial, 'the build-info file there and here are two files');
});

test('with no test machine nothing moves: the checks run here as before', () => {
  const { repo, write } = fixture();
  write('web/src/a.ts', 'export const a = 3;\n');
  write('Api/Svc/A.cs', 'class A { }\n');
  const { checks } = planChecks({ repo, base: 'base', node: process.execPath, remote: null });
  assert.equal(named(checks, 'lint web')[0].name, 'lint web (1 file)');
  assert.equal(named(checks, 'lint web')[0].cmd, process.execPath);
  assert.equal(named(checks, 'format Api')[0].cmd, 'dotnet');
  assert.ok(checks.every((c) => !c.remote && !c.local));
});

test('build: no setting is one skipped line; a doc-only change owes none; each side named in sanad.build is built when a code file under it changed; a bad entry is named', () => {
  const { repo, git, write } = fixture();
  write('web/src/a.ts', 'export const a = 4;\n');
  const none = planChecks({ repo, base: 'base', node: process.execPath, remote: null });
  assert.deepEqual(none.skipped.find((s) => s.name === 'build'), { name: 'build', why: 'no build is named: git config --add sanad.build "<folder>|<command>", one per side' });
  assert.equal(named(none.checks, 'build').length, 0);
  write('web/src/a.ts', 'export const a = 1;\n');
  write('docs/guide.md', '# Guide, edited\n');
  assert.equal(planChecks({ repo, base: 'base', node: process.execPath, remote: null }).skipped.some((s) => s.name === 'build'), false, 'a doc-only change: no build line');

  git('config', '--add', 'sanad.build', 'web|node build.js');
  git('config', '--add', 'sanad.build', 'Api|dotnet build Api.sln');
  write('web/src/a.ts', 'export const a = 5;\n');
  const plan = planChecks({ repo, base: 'base', node: process.execPath, remote: null });
  assert.deepEqual(named(plan.checks, 'build').map((c) => c.name), ['build web'], 'only the side with a changed code file');
  const [build] = named(plan.checks, 'build');
  assert.equal(build.cmd, 'node build.js'); assert.equal(build.shell, true);
  assert.equal(path.resolve(build.cwd), path.resolve(repo, 'web'));
  assert.equal(plan.skipped.some((s) => s.name === 'build'), false);
  const there = planChecks({ repo, base: 'base', node: process.execPath, remote: REMOTE });
  const [remote] = named(there.checks, 'build');
  assert.equal(remote.name, 'build web (on pc2)');
  assert.equal(remote.args.at(-1), String.raw`set "PATH=C:\n;%PATH%" && cd /d C:\r\App-sanad-feat-abc123\web && node build.js`);
  assert.equal(remote.local.name, 'build web');

  git('config', '--add', 'sanad.build', 'web');
  git('config', '--add', 'sanad.build', '../outside|make');
  git('config', '--add', 'sanad.build', 'gone|make');
  const bad = named(planChecks({ repo, base: 'base', node: process.execPath, remote: null }).checks, 'build').filter((c) => c.notRun).map((c) => c.notRun);
  assert.deepEqual(bad, [
    'the setting sanad.build "web" names no command: it is "<folder>|<command>"',
    'the setting sanad.build "../outside|make" names a folder outside the repository',
    'the setting sanad.build "gone|make" names a folder that is not in this repository',
  ]);
});

test('build runs here with no test machine, through the shell, and fails the run when the build fails', async () => {
  const { repo, git, write } = fixture();
  git('config', '--add', 'sanad.build', 'web|node build.js');
  write('web/src/a.ts', 'export const a = "BUILDBAD";\n');
  const red = await preReview({ repo, base: 'base', node: process.execPath, remote: null, noCache: true, part: 'code' });
  assert.match(red.text, /✗ build web[^\n]*\n\s+build failed/);
  write('web/src/a.ts', 'export const a = 6;\n');
  const green = await preReview({ repo, base: 'base', node: process.execPath, remote: null, noCache: true, part: 'code' });
  assert.match(green.text, /✓ build web/);
});

// A stand-in for every check: the test machine's answer by `there`, a pass here.
// A NOT RUN check fails, as the real runner judges it.
const fakeRun = (there) => async (c) => (c.notRun ? { ...c, code: 1, out: c.notRun, ms: 0 }
  : c.cmd === 'ssh' ? { ...c, ms: 1, ...there(c) } : { ...c, code: 0, out: 'ran here', ms: 1 });

test('the test machine cannot be used: a check whose tools are here runs here, with one HERE line; one with no tools here is NOT RUN', async () => {
  const { repo, write } = fixture();
  write('web/src/a.ts', 'export const a = 7;\n');
  write('app/src/b.js', 'export const b = 7;\n');
  const r = await preReview({ repo, base: 'base', node: process.execPath, remote: REMOTE, noCache: true, part: 'code',
    sync: () => ({ ok: false, text: 'REMOTE-DOWN: pc2 does not answer' }), run: fakeRun(() => ({ code: 0, out: '' })) });
  assert.equal((r.text.match(/HERE: /g) || []).length, 1, 'one line, said once: ' + r.text);
  assert.match(r.text, /^ {2}HERE: pc2 could not be used \(REMOTE-DOWN: pc2 does not answer\); the checks whose tools are on this PC run here$/m);
  assert.match(r.text, /✓ lint web \(1 file\) \(\d/);
  assert.match(r.text, /✓ types web \(\d/);
  assert.equal(r.ok, false, 'a check left NOT RUN fails the run');
  assert.match(r.text, /✗ lint app \(1 file, on pc2\) — NOT RUN\n\s+not run on pc2: REMOTE-DOWN: pc2 does not answer/);
});

test('a run there that gave no answer about the code (connection lost, tool missing in the clone) runs here; a real failure there stays a failure', async () => {
  const { repo, write } = fixture();
  write('web/src/a.ts', 'export const a = 8;\n');
  // 1.6.4 item 2: the sync names the tree of this very code (here the stand-in names none); another tree is never counted.
  const ok = () => ({ ok: true });
  const lost = await preReview({ repo, base: 'base', node: process.execPath, remote: REMOTE, noCache: true, part: 'code', sync: ok,
    run: fakeRun((c) => (c.name.startsWith('lint') ? { code: 255, out: 'Connection reset' } : { code: 0, out: '' })) });
  assert.match(lost.text, /HERE: pc2: the connection was lost \(ssh exit 255\); the checks whose tools are on this PC run here/);
  assert.match(lost.text, /✓ lint web \(1 file\) \(\d/);
  assert.match(lost.text, /✓ types web \(on pc2\)/, 'the other check stays on the test machine');
  const missing = await preReview({ repo, base: 'base', node: process.execPath, remote: REMOTE, noCache: true, part: 'code', sync: ok,
    run: fakeRun(() => ({ code: 1, out: "Error: Cannot find module 'C:\\r\\App\\web\\node_modules\\eslint\\bin\\eslint.js'" })) });
  assert.match(missing.text, /HERE: pc2: its clone has no installed packages for this check/);
  const failed = await preReview({ repo, base: 'base', node: process.execPath, remote: REMOTE, noCache: true, part: 'code', sync: ok,
    run: fakeRun((c) => (c.name.startsWith('lint') ? { code: 1, out: 'src/a.ts: 1 problem' } : { code: 0, out: '' })) });
  assert.match(failed.text, /✗ lint web \(1 file, on pc2\) \([\d.]+ s\)\n\s+src\/a\.ts: 1 problem/);
  assert.doesNotMatch(failed.text, /HERE:/);
  assert.equal(lostThere({ code: 1, out: 'Could not execute because the specified command or file was not found.' }, 'format'), 'its clone has no CSharpier');
  assert.equal(lostThere({ code: 0, out: 'MODULE_NOT_FOUND' }), '', 'a pass is a pass');
});

// ---- the review's fix round (2026-12-06) ----

test('a build that fails on a missing module is a build failure, not a missing tool: only a lost connection sends a build here', () => {
  const missingDep = { code: 1, out: "Error: Cannot find module 'C:\\r\\App\\web\\node_modules\\left-pad\\index.js'\ncode: 'MODULE_NOT_FOUND'" };
  assert.equal(lostThere(missingDep, 'build'), '', 'a build that cannot load a module failed');
  assert.equal(lostThere({ code: 1, out: "Error: Cannot find module './generated/api.js'\ncode: 'MODULE_NOT_FOUND'" }, 'build'), '');
  assert.equal(lostThere(missingDep, 'lint'), '', 'lint\'s own tool is there; a missing plugin is the code\'s failure');
  assert.equal(lostThere({ code: 1, out: 'Could not execute because the specified command or file was not found.' }, 'build'), '');
  assert.equal(lostThere({ code: 255, out: '' }, 'build'), 'the connection was lost (ssh exit 255)');
  assert.equal(lostThere({ code: 1, out: "Error: Cannot find module 'C:\\r\\App\\web\\node_modules\\typescript\\bin\\tsc'" }, 'types'), 'its clone has no installed packages for this check');
});

test('a build named with "&&" runs both commands there: the line goes to the shell as written', () => {
  const { repo, git, write } = fixture();
  git('config', '--add', 'sanad.build', 'web|node --version && node build.js');
  write('web/src/a.ts', 'export const a = 9;\n');
  const [build] = named(planChecks({ repo, base: 'base', node: process.execPath, remote: REMOTE }).checks, 'build');
  assert.equal(build.args.at(-1), String.raw`set "PATH=C:\n;%PATH%" && cd /d C:\r\App-sanad-feat-abc123\web && node --version && node build.js`);
  assert.doesNotMatch(build.args.at(-1), /"&&"/);
});

test('a file moved out of a build folder builds the side it left too', () => {
  const { repo, git } = fixture();
  git('config', '--add', 'sanad.build', 'web|node build.js');
  git('config', '--add', 'sanad.build', 'app|node build.js');
  fs.mkdirSync(path.join(repo, 'web', 'lib'), { recursive: true });
  git('mv', 'app/src/b.js', 'web/lib/b.js'); git('commit', '-qm', 'move');
  assert.deepEqual(named(planChecks({ repo, base: 'base', node: process.execPath, remote: null }).checks, 'build').map((c) => c.name).sort(), ['build app', 'build web']);
});

test('a check that ran here after the test machine failed is not kept: the next run on the same code does not read it as passed there', async () => {
  const { repo, write } = fixture();
  write('web/src/a.ts', 'export const a = 10;\n');
  const down = await preReview({ repo, base: 'base', node: process.execPath, remote: REMOTE, part: 'code',
    sync: () => ({ ok: false, text: 'REMOTE-DOWN: pc2 does not answer' }), run: fakeRun(() => ({ code: 0, out: '' })) });
  assert.match(down.text, /✓ lint web \(1 file\) \(\d/);
  const seen = [];
  const next = await preReview({ repo, base: 'base', node: process.execPath, remote: REMOTE, part: 'code',
    sync: () => ({ ok: true }), run: fakeRun((c) => { seen.push(c.name); return { code: 0, out: '' }; }) });
  assert.ok(seen.includes('lint web (1 file, on pc2)'), 'it runs there now: ' + seen.join(', '));
  assert.doesNotMatch(next.text, /lint web \(1 file, on pc2\) \(same code/);
});

test('the code changed between the start and the sync: nothing runs there or here, and the run fails with the reason', async () => {
  const { repo, write } = fixture();
  write('web/src/a.ts', 'export const a = 11;\n');
  const ran = [];
  const r = await preReview({ repo, base: 'base', node: process.execPath, remote: REMOTE, part: 'code',
    sync: () => ({ ok: true, tree: 'f'.repeat(40) }), run: fakeRun((c) => { ran.push(c.name); return { code: 0, out: '' }; }) });
  assert.equal(r.ok, false);
  assert.match(r.text, /✗ lint web \(1 file, on pc2\) — NOT RUN\n\s+not run on pc2: the code changed after pre-review began \(tree ffffffffffff there, [0-9a-f]{12} at the start\): run pre-review again/);
  assert.doesNotMatch(r.text, /HERE:/);
  assert.deepEqual(ran, []);
});

test('a SYNCED line whose folder holds a space is read, by pre-review and by the proof', async () => {
  const { SYNCED_LINE } = await import('../scripts/pre-review.mjs');
  const { SYNCED_PROOF } = await import('../scripts/red-proof.mjs');
  const commit = 'a'.repeat(40), tree = 'b'.repeat(40);
  const line = `TASK-FOLDER: made C:/r/My App-sanad-x-abc123 for C:/w\nSYNCED pc2:C:/r/My App-sanad-x-abc123 ${commit} tree ${tree}\r\n`;
  assert.equal(SYNCED_LINE.exec(line)[1], tree);
  assert.deepEqual(SYNCED_PROOF.exec(line).slice(1), [commit, tree]);
  assert.equal(SYNCED_LINE.exec('SYNCED pc-test ' + commit + ' tree ' + tree)[1], tree, 'the old shape still reads');
});

test('the proof\'s copies link a node_modules that is itself a link (a task folder on the test machine)', async () => {
  const { moduleFolders } = await import('../scripts/red-proof.mjs');
  const top = fs.mkdtempSync(path.join(root, 'mods-'));
  const shared = fs.mkdtempSync(path.join(root, 'shared-'));
  fs.mkdirSync(path.join(top, 'web')); fs.mkdirSync(path.join(top, 'api', 'node_modules'), { recursive: true });
  fs.symlinkSync(shared, path.join(top, 'web', 'node_modules'), 'junction');
  fs.writeFileSync(path.join(top, 'node_modules'), 'a file, not packages\n');
  assert.deepEqual(moduleFolders(top).sort(), ['api/node_modules', 'web/node_modules']);
});

test('remoteOf names this work folder\'s own folder beside the clone, from its branch', () => {
  const { repo, git } = fixture();
  assert.equal(remoteOf(repo), null);
  git('checkout', '-qb', 'feat/build-there');
  git('config', 'sanad.remoteHost', 'pc2'); git('config', 'sanad.remoteRepo', 'C:\\r\\App'); git('config', 'sanad.remoteNode', 'C:/n/node.exe');
  // 2026-12-22 (owner, 1.6.5 addition O): "The owner's own session without a task also uses it. Bot sessions keep today's
  // rules." This replaces the 2026-12-11 line here (the saved settings alone name no test machine) for his own session only.
  for (const k of ['ORCA_AGENT_SESSION_ID', 'ORCA_TERMINAL_HANDLE', 'ORCA_USER_DATA_PATH']) delete process.env[k];
  process.env.ORCA_BOT_TOOLS_TOKEN = 'x';
  try { assert.equal(remoteOf(repo), null, 'a bot session: saved, not asked for in this task'); } finally { delete process.env.ORCA_BOT_TOOLS_TOKEN; }
  const own = remoteOf(repo);
  assert.equal(own?.host, 'pc2', 'the owner\'s own session with no task');
  askSecondPc(repo, { state: process.env.SANAD_STATE_DIR });
  const r = remoteOf(repo);
  assert.equal(r.repo, own.repo, 'the same folder with and without a task');
  assert.equal(r.host, 'pc2');
  assert.match(r.repo, /^C:\/r\/App-sanad-feat-build-there-[0-9a-f]{6}$/);
  assert.equal(r.node, 'C:/n/node.exe');
});

test('a test spec for the test machine carries the same command for this PC', async () => {
  const { specFor } = await import('../scripts/specs.mjs');
  const top = path.join(root, 'top');
  const spec = specFor({ words: ['dotnet', 'test', 'Api.Tests'], cwd: path.join(top, 'Api'), top, outputRoot: path.join(root, 'out'), machine: { host: 'pc2', repo: 'C:/r/App-sanad-x-abc123' } });
  assert.match(spec.args.at(-1), /^cd \/d C:\\r\\App-sanad-x-abc123\\Api && dotnet test Api\.Tests$/);
  assert.deepEqual(spec.here, { executable: 'dotnet', args: ['test', 'Api.Tests'], cwd: path.join(top, 'Api').replace(/\\/g, '/') });
  assert.equal(specFor({ words: ['dotnet', 'test'], cwd: top, top, outputRoot: path.join(root, 'out') }).here, undefined, 'no test machine: no second command');
});

test('evidence: a spec for the test machine runs here with one HERE line when the machine does not answer before the check; with no command for here, it fails as before', async () => {
  const { hereFallback } = await import('../scripts/evidence.mjs');
  const down = { status: 'failed', nativeExitCode: null, remote: { host: 'pc2' }, reason: 'Cannot read the code on the test machine (pc2) before the check.' };
  // An absolute folder of this system ("C:/w" is not absolute on Linux or macOS).
  const cmd = { executable: process.execPath, args: ['-e', '0'], cwd: process.platform === 'win32' ? 'C:/w' : '/w' };
  assert.equal(hereFallback({ here: cmd }, down), true);
  assert.equal(hereFallback({}, down), false, 'no command for here');
  assert.equal(hereFallback({ here: cmd }, { ...down, reason: 'Cannot read the code on the test machine (pc2) after the check.' }), false, 'a run that started there is its answer');
  assert.equal(hereFallback({ here: cmd }, { ...down, reason: 'The test machine holds other code (tree x; this folder is y). Run remote-sync.sh, then the check again.' }), false);
  assert.equal(hereFallback({ here: { ...cmd, executable: 'ssh' } }, down), false, 'here is this PC, never ssh');

  const { repo, git } = fixture();
  git('config', 'sanad.remoteHost', 'sanad-no-such-host.invalid'); git('config', 'sanad.remoteRepo', 'C:/r/App');
  askSecondPc(repo, { state: process.env.SANAD_STATE_DIR });   // 2026-12-11 (PR 1 item 3): asked for in this task
  const { taskOf } = await import('../../../scripts/remote/task-folder.mjs');
  const folder = taskOf(repo).folder.replace(/\//g, '\\');
  // 2026-12-22 (third review of 1.6.5): this started the real ssh with a name that cannot exist. A test run starts only a
  // stand-in now: Node under that name, which ends as ssh does when no machine answers (255). The load has its own stand-in.
  const SSH = path.join(root, process.platform === 'win32' ? 'ssh.exe' : 'ssh'), asked = path.join(root, 'ssh-asked');
  fs.copyFileSync(process.execPath, SSH);
  if (process.platform !== 'win32') fs.chmodSync(SSH, 0o755);
  const noAnswer = `require('node:fs').writeFileSync(${JSON.stringify(asked)}, ''); process.exit(255)`;
  const out = path.join(root, 'out');
  const spec = (withHere) => {
    const file = path.join(root, `spec-${withHere ? 'here' : 'none'}.json`);
    fs.writeFileSync(file, JSON.stringify({ executable: SSH, args: ['-e', noAnswer, 'sanad-no-such-host.invalid', `cd /d ${folder} && node -p 40+2`],
      // 2026-12-22 (review of 1.6.5): `here` runs only when it is the line's own command, so this one is (it was another).
      cwd: repo, outputRoot: out, timeoutMs: 60000, ...(withHere ? { here: { executable: process.execPath, args: ['-p', '40+2'], cwd: repo } } : {}) }));
    return spawnSync(process.execPath, [path.join(here, '..', 'scripts', 'evidence.mjs'), '--spec', file], { encoding: 'utf8', windowsHide: true, timeout: 120000, env: { ...process.env, SANAD_TEST_LOAD_THERE: 'none' } });
  };
  const ran = spec(true);
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  // 2026-12-16 (owner, family 54): the tool chooses the place first (place-run.mjs); a machine that does not answer sends
  // the run here, and the one PLACED line (also kept in the receipt) says so.
  assert.match(ran.stdout, /^PLACED: this PC — sanad-no-such-host\.invalid does not answer; this PC has room$/m);
  const receipt = JSON.parse(/^CHECK_COMPLETED (.*)$/m.exec(ran.stdout)[1]);
  assert.equal(receipt.placed, 'this PC — sanad-no-such-host.invalid does not answer; this PC has room');
  assert.equal(receipt.status, 'passed');
  assert.equal(receipt.executable, process.execPath, 'the receipt is of the run here');
  assert.equal(receipt.remote, undefined);
  assert.match(fs.readFileSync(receipt.stdout, 'utf8'), /^42\s*$/, 'its output on this PC');
  const refused = spec(false);
  assert.ok(fs.existsSync(asked), 'the machine was asked: ' + refused.stdout + refused.stderr);
  assert.notEqual(refused.status, 0);
  assert.doesNotMatch(refused.stdout, /HERE:/);
  assert.match(refused.stdout, /Cannot read the code on the test machine \(sanad-no-such-host\.invalid\) before the check\./);
});
