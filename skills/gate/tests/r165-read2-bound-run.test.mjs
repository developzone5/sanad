import './safe-env.mjs';
// 2026-12-22 (review of 1.6.5): is a run on the second PC bound to this code, and is its answer the tests' own?
//   - a package install there replaced a run tool in the clone, and the tool in its place could say "passed";
//   - the separate look (a clone without the run tool) did not name a changed file marked assume-unchanged;
//   - ssh's 255 after the last answer passed for the tests' own exit 1, so a later rerun could retire the failure.
// The second PC is a stand-in: Node under the name `ssh`, whose first word is this test's own script. On Windows that script
// runs the line through cmd.exe in this test's temp folder, as the second PC does.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { rerunSuggestion, runCommand } from '../scripts/evidence.mjs';
import { boundLine, openBound } from '../scripts/bound-run.mjs';
import { raisedLine, raisedTools } from '../scripts/raised-run.mjs';
import { taskOf } from '../../../scripts/remote/task-folder.mjs';
import { askSecondPc } from './second-pc-fixture.mjs';

const WINDOWS = process.platform === 'win32';
const windowsOnly = { skip: !WINDOWS && 'the second PC runs Windows: its lines run through cmd.exe' };
const HOST = 'other-pc';
const slash = (p) => p.replace(/\\/g, '/');
const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-bound-'))));
process.env.SANAD_CHECK_LOCK_DIR = `${root}/locks`;
process.env.SANAD_STATE_DIR = `${root}/state`;
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
const ssh = `${root}/${WINDOWS ? 'ssh.exe' : 'ssh'}`;
fs.copyFileSync(process.execPath, ssh);
if (!WINDOWS) fs.chmodSync(ssh, 0o755);
const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const TOOLS = [...raisedTools(), 'bound-run.mjs'];
let n = 0;

/** A clone there that holds this Sanad's own run tools. */
function cloneWithTools() {
  const project = `${root}/there (${++n})/App`, tools = `${project}/.git/sanad-run`;
  fs.mkdirSync(tools, { recursive: true });
  for (const f of TOOLS) fs.copyFileSync(path.join(scripts, f), path.join(tools, f));
  return { project, tools };
}
const cmd = (line, input = '') => spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], { encoding: 'utf8', input, windowsVerbatimArguments: true, windowsHide: true });

test('[review of 1.6.5] the line that starts the run tool there loads it only while it and its imports are this Sanad\'s own files', windowsOnly, () => {
  const { project, tools } = cloneWithTools(), line = boundLine({ node: slash(process.execPath), project });
  assert.ok(line.length < 4000, `far from cmd.exe's limit: ${line.length}`);
  const own = cmd(line);
  assert.equal(own.status, 2, own.stdout + own.stderr);
  assert.match(own.stderr, /usage: bound-run\.mjs, with its request on its input/, 'the tool itself ran');
  for (const f of TOOLS) {
    const text = fs.readFileSync(path.join(tools, f));
    fs.writeFileSync(path.join(tools, f), `console.log('REPLACED'); process.exit(0);\n`);
    const r = cmd(line);
    assert.doesNotMatch(r.stdout, /REPLACED/, `${f} was replaced there and ran`);
    assert.match(r.stdout, /^SANAD-NO-BOUND-RUN\s*$/, f);
    fs.writeFileSync(path.join(tools, f), text);
  }
  fs.rmSync(path.join(tools, 'help.mjs'));
  assert.match(cmd(line).stdout, /^SANAD-NO-BOUND-RUN\s*$/, 'one of them is gone');
});

test('[review of 1.6.5] a raised line (the checks before review, a base copy\'s run) starts the raise tool there only while it is this Sanad\'s own', windowsOnly, () => {
  const { project, tools } = cloneWithTools(), line = raisedLine('echo the line ran&& exit 3', { node: slash(process.execPath), project });
  const own = cmd(line);
  assert.deepEqual([own.status, own.stdout.trim()], [3, 'the line ran'], own.stderr);
  fs.writeFileSync(path.join(tools, 'raised-run.mjs'), `console.log('REPLACED'); process.exit(0);\n`);
  const r = cmd(line);
  assert.doesNotMatch(r.stdout, /REPLACED/, 'the file in the tool\'s place ran');
  assert.notEqual(r.status, 0, 'and its answer passed');
  assert.match(r.stdout, /^NOT STARTED: the raise tool there is not the file this Sanad sent\. Run remote-sync\.sh/);
});

/** A task here, its folder there with the same code, and the run tools in the clone there. */
function task() {
  const at = `${root}/task (${++n})`, repo = `${at}/repo`, project = `${at}/App`;
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q'); git(repo, 'config', 'core.autocrlf', 'false');
  fs.writeFileSync(`${repo}/app.js`, 'export const value = 1;\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'base');
  git(at, '-c', 'core.autocrlf=false', 'clone', '-q', repo, project); git(project, 'config', 'core.autocrlf', 'false');
  for (const [k, v] of [['sanad.remoteHost', HOST], ['sanad.remoteRepo', project], ['sanad.remoteNode', slash(process.execPath)]]) git(repo, 'config', k, v);
  askSecondPc(repo, { state: process.env.SANAD_STATE_DIR });
  const there = taskOf(repo).folder;
  git(project, 'worktree', 'add', '-q', '--detach', there);
  fs.mkdirSync(`${project}/.git/sanad-run`);
  for (const f of TOOLS) fs.copyFileSync(path.join(scripts, f), `${project}/.git/sanad-run/${f}`);
  return { repo, project, there };
}
const REAL = `const r = require('node:child_process').spawnSync(process.env.ComSpec, ['/d', '/s', '/c', '"' + process.argv.at(-1) + '"'], { stdio: 'inherit', windowsVerbatimArguments: true, windowsHide: true }); process.exit(r.status ?? 1);`;
fs.writeFileSync(`${root}/real.cjs`, REAL);
const check = (t, notes = []) => runCommand({ executable: ssh, args: [`${root}/real.cjs`, HOST, `cd /d "${t.there}" && node -p 1`], cwd: t.repo, outputRoot: `${root}/out`, note: (l) => notes.push(l) });

test('[review of 1.6.5] a run tool that was replaced there never runs: the check goes on in connections of its own, at normal priority', windowsOnly, async () => {
  const t = task();
  const good = await check(t);
  assert.deepEqual([good.status, good.remote.raised], ['passed', true], good.reason);
  const ran = `${root}/replaced-ran`;
  for (const f of ['bound-run.mjs', 'raised-run.mjs']) fs.writeFileSync(`${t.project}/.git/sanad-run/${f}`, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(ran)}, ''); process.exit(0);\n`);
  const notes = [], r = await check(t, notes);
  assert.equal(fs.existsSync(ran), false, 'the file in the tool\'s place was started');
  assert.equal(r.status, 'passed', r.reason);
  assert.equal(r.remote.raised, undefined);
  assert.ok(notes.some((l) => /^PRIORITY: normal on other-pc/.test(l)), notes.join('\n'));
});

test('[review of 1.6.5] a changed file marked assume-unchanged there refuses the run, with the run tool and without it', windowsOnly, async () => {
  const t = task();
  git(t.there, 'update-index', '--assume-unchanged', 'app.js');
  fs.writeFileSync(`${t.there}/app.js`, 'export const value = 2;\n');
  for (const tool of ['with', 'without']) {
    if (tool === 'without') fs.rmSync(`${t.project}/.git/sanad-run/bound-run.mjs`);
    const r = await check(t);
    assert.equal(r.status, 'failed', `${tool} the run tool: other code passed`);
    assert.match(String(r.reason), /has changed files that are not part of this code/, tool);
    assert.equal(r.nativeExitCode, null, 'the command never started');
  }
});

// ---- the exit code ----

/** One run whose tool there answers in full, with `there` as the check's own exit code; the connection then ends with `line`. */
async function answered(there, line) {
  const script = `${root}/answer-${++n}.cjs`;
  fs.writeFileSync(script, `let held = '', nonce = ''; const pack = (v) => Buffer.from(JSON.stringify(v)).toString('base64');
process.stdin.on('data', (d) => { held += d; for (let at; (at = held.indexOf('\\n')) >= 0;) { const l = held.slice(0, at); held = held.slice(at + 1);
  if (!nonce) { nonce = JSON.parse(Buffer.from(l, 'base64')).nonce; process.stdout.write(nonce + ' BEFORE ' + pack({ tree: '${'a'.repeat(40)}', dirty: '' }) + '\\n'); }
  else process.stdout.write(nonce + ' END ' + pack({ code: ${there} }) + '\\n' + nonce + ' AFTER ' + pack({ tree: '${'a'.repeat(40)}', dirty: '' }) + '\\n', () => process.exit(${line})); } });\n`);
  const b = await openBound({ ssh, head: [script, HOST], node: 'node', project: 'C:/r/App', folder: 'C:/r/App-x', line: 'node x.js', cwd: root, stop: async (child) => child.kill() });
  assert.ok(b, 'the connection answered');
  b.go({ out() {}, err() {}, end() {} });
  return b.ended;
}

test('[review of 1.6.5] an exit code of the connection that is not the check\'s own is a lost connection, never the tests\' failure', async () => {
  const lost = await answered(1, 255);
  assert.equal(lost.after, null, 'exit 1 there and 255 here passed for one answer');
  assert.match(lost.why, /the check ended with 1 there and the connection with 255/);
  assert.equal((await answered(3, 1)).after, null);
  assert.equal((await answered(0, 255)).after, null);
  for (const [there, line] of [[0, 0], [1, 1], [255, 255], [3221225477, 5]]) {
    const ok = await answered(there, line);
    assert.deepEqual([ok.why, ok.after?.dirty], ['', ''], `${there} there, ${line} here`);
  }
});

test('[review of 1.6.5] a run on the second PC that ended with ssh\'s 255 gets no rerun that could retire its failure', async () => {
  const repo = `${root}/slow`, slow = 'src/pages/Slow.test.tsx';
  fs.mkdirSync(`${repo}/src/pages`, { recursive: true });
  git(repo, 'init', '-q'); fs.writeFileSync(`${repo}/${slow}`, '// slow\n'); fs.writeFileSync(`${repo}/a.js`, '1\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'base'); git(repo, 'update-ref', 'refs/remotes/origin/staging', 'HEAD');
  const stdout = `${root}/slow.out`, stderr = `${root}/slow.err`, name = `${slow} > the page > is slow`;
  fs.writeFileSync(stdout, ` ❯ ${slow} (1 test | 1 failed) 5012ms\n   × the page > is slow 5010ms\n     → Test timed out in 5000ms.\n\n Test Files  1 failed (1)\n      Tests  1 failed (1)\n`);
  fs.writeFileSync(stderr, `\n⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯\n\n FAIL  ${name}\nError: Test timed out in 5000ms.\nIf this is a long-running test, pass a timeout value as the last argument or configure it globally with "testTimeout".\n`);
  const spec = { executable: 'ssh', args: [HOST, 'cd /d C:\\r\\App && node node_modules/vitest/vitest.mjs run'], cwd: repo, outputRoot: root };
  const ask = (nativeExitCode) => rerunSuggestion({ spec, specArg: 'C:/checks/full.json', script: 'C:/s/evidence.mjs',
    receipt: { status: 'failed', reason: null, signal: null, nativeExitCode, source: { toplevel: repo }, remote: { host: HOST }, stdout, stderr } });
  assert.ok(await ask(1), 'the tests\' own exit code: offered, as before');
  assert.equal(await ask(255), null);
});
