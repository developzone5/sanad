// 2026-12-21 (owner, 1.6.5 item 3): "when the suite ran on the test machine, the tool runs each untouched failing test file
// alone there, on the task's copy and on a copy of the base commit there, by the same receipt rules, fills the list, and
// removes only the base copy it made. Nothing runs on the main PC. The suite still stays failed, as today."
// These tests pin, on throwaway repositories and a stand-in second PC: a failed suite there gets OLD FAILURE and FROM THIS
// CHANGE from runs alone there and on a base copy there, made by the clone's own task-folder.mjs and removed after; every
// run goes through ssh; the known list fills; a copy that cannot be made says so and lists nothing; and a hand-written
// suite spec for the second PC with no `here` is still known as the task's suite.
// The second PC is Node itself under the name "ssh" (as evidence-remote.test.mjs): it gets `-e <script>`, then the host
// and the remote line, and plays the machine in this test's own temp folder ("C:/R/..." there is <root>/pc2/... here).
// Nothing reaches a real host. Temp folders only: a state folder, a lock folder and a git config of this test's own.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RUN_THERE, askSecondPc } from './second-pc-fixture.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const taskTool = path.resolve(scripts, '..', '..', '..', 'scripts', 'remote', 'task-folder.mjs');
const slash = (p) => String(p).replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-there-'))));
for (const d of ['state', 'locks', 'pc2']) fs.mkdirSync(`${root}/${d}`, { recursive: true });
process.env.SANAD_STATE_DIR = `${root}/state`;
process.env.SANAD_CHECK_LOCK_DIR = `${root}/locks`;
fs.writeFileSync(`${root}/gitconfig`, '[user]\n\tname = There Test\n\temail = there@example.invalid\n[core]\n\tautocrlf = false\n[init]\n\tdefaultBranch = main\n');
process.env.GIT_CONFIG_GLOBAL = `${root}/gitconfig`;
process.env.GIT_CONFIG_NOSYSTEM = '1';
delete process.env.NODE_TEST_CONTEXT;   // the runs alone start node --test themselves; inside a test run it would run nothing
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
// Loaded inside each test, so an export the old code lacks fails that test alone.
const tool = (name) => import(pathToFileURL(path.join(scripts, name)).href);

// The stand-in second PC. Every line it gets goes to calls.log. A line is `cd /d <folder> && <rest>`: the tree look
// (git), the clone's own task-folder.mjs (prepare / remove), or a `node` command; `if exist …` says nothing.
const ssh = `${root}/${process.platform === 'win32' ? 'ssh.exe' : 'ssh'}`;
fs.copyFileSync(process.execPath, ssh);
if (process.platform !== 'win32') fs.chmodSync(ssh, 0o755);
const PC2 = `
const fs = require('fs'), cp = require('child_process');
const R = process.env.R165_PC2, line = process.argv[process.argv.length - 1];
fs.appendFileSync(process.env.R165_LOG, line + '\\n');
const map = (s) => s.replace(/[A-Za-z]:[\\\\/]R(?=[\\\\/])/g, R).replace(/\\\\/g, '/');
const m = /^cd \\/d ("[^"]+"|\\S+) && ([\\s\\S]*)$/.exec(line);
if (!m) process.exit(/^if exist /.test(line) ? 0 : 1);
const dir = map(m[1].replace(/"/g, '')), rest = m[2];
const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
${RUN_THERE}
const run = (exe, args) => runThere(exe, args, { cwd: dir, env });
if (rest.startsWith('git rev-parse HEAD^^{tree}')) {
  const g = (...a) => cp.execFileSync('git', a, { cwd: dir, encoding: 'utf8' });
  process.stdout.write(g('rev-parse', 'HEAD^{tree}') + g('diff', 'HEAD', '--name-status', '--no-renames') + g('ls-files', '--others', '--exclude-standard', '-t'));
  process.exit(0);
}
const words = (rest.match(/"[^"]*"|\\S+/g) || []).map((w) => map(w.replace(/"/g, '')));
if (/sanad-task-folder\\.mjs$/.test(words[1] || '')) run(process.execPath, words.slice(1));
if (words[0] === 'node') run(process.execPath, words.slice(1));
process.exit(1);
`;
const sshHead = ['-e', PC2, 'pc2'];
process.env.R165_PC2 = `${root}/pc2`;
process.env.R165_LOG = `${root}/calls.log`;
const calls = () => { try { return fs.readFileSync(`${root}/calls.log`, 'utf8').split(/\r?\n/).filter(Boolean); } catch { return []; } };

const git = (repo, ...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const LIB = 'export const add = (a, b) => a + b;\n';
const LIB_TEST = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from './lib.mjs';\ntest('adds two numbers', () => { assert.equal(add(1, 2), 3); });\n";
const OLD_TEST = "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('the promo ends this year', () => { assert.equal(new Date('2020-01-01').getUTCFullYear(), new Date().getUTCFullYear()); });\n";

let n = 0;
/** A repository whose change breaks lib.test.mjs (old.test.mjs fails on the base too), its clone and task folder "there". */
async function task({ tool: keepTool = true } = {}) {
  const name = `t${++n}`, repo = `${root}/${name}`, notes = `${root}/notes-${name}`;
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q');
  write(`${repo}/lib.mjs`, LIB); write(`${repo}/lib.test.mjs`, LIB_TEST); write(`${repo}/old.test.mjs`, OLD_TEST);
  git(repo, 'add', 'lib.mjs', 'lib.test.mjs', 'old.test.mjs'); git(repo, 'commit', '-q', '-m', 'base'); git(repo, 'branch', 'base');
  write(`${repo}/lib.mjs`, 'export const add = (a, b) => a - b;\n');
  git(repo, 'add', 'lib.mjs'); git(repo, 'commit', '-q', '-m', 'the change');
  const project = `C:/R/App-${name}`;
  git(repo, 'config', 'sanad.remoteHost', 'pc2'); git(repo, 'config', 'sanad.remoteRepo', project);
  const notesDir = await tool('notes-dir.mjs');
  notesDir.writeTask(notes, { repo, base: 'base', sides: [], suite: 'node --test lib.test.mjs old.test.mjs' });
  askSecondPc(repo, { state: process.env.SANAD_STATE_DIR, notes });
  // The clone there and the task's own folder in it, at this commit, as remote-sync.sh makes them.
  const { taskOf } = await import(pathToFileURL(taskTool).href);
  const t = taskOf(repo), local = (p) => p.replace(/^C:\/R/, `${root}/pc2`);
  execFileSync('git', ['clone', '-q', repo, local(project)], { windowsHide: true, stdio: 'ignore' });
  if (keepTool) fs.copyFileSync(taskTool, `${local(project)}/.git/sanad-task-folder.mjs`);
  execFileSync(process.execPath, [taskTool, 'prepare', '--project', local(project), '--folder', local(t.folder), '--name', t.name, '--commit', git(repo, 'rev-parse', 'HEAD'), '--owner', repo, '--machine', 'here'], { windowsHide: true, stdio: 'ignore' });
  const spec = { executable: ssh, args: [...sshHead, `cd /d ${t.folder} && node --test lib.test.mjs old.test.mjs`], cwd: repo, outputRoot: `${notes}/evidence`, timeoutMs: 120000 };
  return { repo, notes, spec, there: t.folder, local, project };
}
/** The task's suite on the test machine (through the real evidence helper), then the old-failures check of it. */
async function suiteThere(t) {
  const { runCommand } = await tool('evidence.mjs');
  const receipt = await runCommand(t.spec);
  assert.equal(receipt.status, 'failed', JSON.stringify(receipt));
  assert.ok(receipt.remote, 'the suite ran on the test machine');
  const ran = [];
  const r = await (await tool('old-failures.mjs')).checkOldFailures({ receipt, spec: t.spec, notesDir: t.notes, run: (s) => { ran.push(s); return runCommand(s); } });
  return { receipt, r, text: r ? r.lines.join('\n') : '', ran };
}
const knownOf = async (repo) => (await tool('old-failures.mjs')).knownStore(repo);

test('[1.6.5 item 3] a failed suite on the test machine is compared there, alone and on a base copy there, and the list fills', async () => {
  const t = await task();
  const before = calls().length;
  const { receipt, r, text, ran } = await suiteThere(t);
  assert.equal(r.receipt, receipt, 'the suite\'s receipt is never changed');
  assert.equal(receipt.status, 'failed', 'the suite stays failed');
  assert.match(text, /^OLD FAILURE: old\.test\.mjs — fails alone on pc2 \(receipt [\w-]+\) and alone on the base commit [0-9a-f]{7} on pc2 \(receipt [\w-]+\): old failure, not from this change; the suite stays failed$/m, text);
  assert.match(text, /^FROM THIS CHANGE: lib\.test\.mjs — fails alone on pc2 \(receipt [\w-]+\) and passes alone on the base commit [0-9a-f]{7} on pc2 \(receipt [\w-]+\)$/m, text);
  assert.doesNotMatch(text, /NOT CHECKED|NOT REMOVED/, text);
  // The list in Sanad's own state folder holds the old failure for this base.
  const store = await knownOf(t.repo);
  assert.equal(store.base, git(t.repo, 'rev-parse', 'base'));
  assert.deepEqual(store.files, ['old.test.mjs']);
  assert.deepEqual((await tool('old-failures.mjs')).oldFailuresOf(t.notes), ['old.test.mjs']);
  // Nothing ran on this PC: every run of the task's folder went through ssh, and the base runs went there too.
  assert.ok(ran.length >= 2 && ran.every((s) => s.executable === ssh && s.args.slice(0, 3).join('\n') === sshHead.join('\n')), JSON.stringify(ran.map((s) => s.executable)));
  const mine = calls().slice(before);
  const copyLine = mine.find((l) => / prepare --project /.test(l));
  assert.ok(copyLine, 'the base copy was made there by the clone\'s own tool');
  const copy = /--folder "([^"]+)"/.exec(copyLine)[1];
  assert.match(copy, /^C:\/R\/App-t\d+-sanad-old-[0-9a-f]{7}-[0-9a-f]{6}$/);
  assert.ok(mine.some((l) => l.startsWith(`cd /d "${copy}" && node --test old.test.mjs`)), mine.join('\n'));
  // Only the copy it made is gone; the task's own folder and the clone stay.
  assert.ok(mine.some((l) => / remove --project .* --name old-/.test(l)), 'the copy is removed');
  assert.equal(fs.existsSync(t.local(copy)), false, 'the base copy is removed');
  assert.ok(fs.existsSync(t.local(t.there)), 'the task\'s folder stays');
  assert.doesNotMatch(git(t.local(t.project), 'worktree', 'list'), /sanad-old-/);
  // Each base run kept its own receipt, bound to the base commit's tree there before and after.
  const baseRuns = fs.readdirSync(`${t.notes}/evidence/old-failures`).filter((d) => d.startsWith('base-'));
  assert.equal(baseRuns.length, 2);
  for (const d of baseRuns) {
    const [check] = fs.readdirSync(`${t.notes}/evidence/old-failures/${d}`);
    const meta = JSON.parse(fs.readFileSync(`${t.notes}/evidence/old-failures/${d}/${check}/metadata.json`, 'utf8'));
    assert.equal(meta.remote.treeBefore, git(t.repo, 'rev-parse', 'base^{tree}'));
    assert.equal(meta.remote.treeAfter, meta.remote.treeBefore);
    assert.equal(meta.reason, null);
  }
});

test('[1.6.5 item 3] the next failed suite there reports the listed file from the list, with no copy made', async () => {
  const t = await task();
  await suiteThere(t);
  const before = calls().length;
  const { text } = await suiteThere(t);
  assert.match(text, /^OLD FAILURE: old\.test\.mjs — on this repository's list of tests that already fail on the base commit [0-9a-f]{7} /m, text);
  assert.match(text, /^FROM THIS CHANGE: lib\.test\.mjs — fails alone on pc2/m, text);
  assert.equal(calls().slice(before).filter((l) => / node --test old\.test\.mjs$/.test(l)).length, 0, 'the listed file is not run again');
});

test('[1.6.5 item 3] a base copy that cannot be made there says so, lists nothing, and the suite stays failed', async () => {
  const t = await task({ tool: false });
  const { receipt, text } = await suiteThere(t);
  assert.equal(receipt.status, 'failed');
  assert.match(text, /^OLD FAILURES NOT CHECKED: old\.test\.mjs — no copy of the base commit could be made on pc2 \(the copy tool ended with exit 1\); the suite stays failed$/m, text);
  assert.doesNotMatch(text, /^OLD FAILURE:|^FROM THIS CHANGE:|NOT REMOVED/m, text);
  const store = await knownOf(t.repo);
  assert.deepEqual(store.files, []);
});

test('[1.6.5 item 3] a suite spec for the test machine with no `here` (written by hand) is known as the task\'s suite', async () => {
  const t = await task();
  const old = await tool('old-failures.mjs');
  assert.equal(typeof old.suiteCommandHere, 'function', 'old-failures.mjs reads the command a spec for the test machine runs');
  const here = await old.suiteCommandHere(t.spec);
  assert.deepEqual(here, { executable: 'node', args: ['--test', 'lib.test.mjs', 'old.test.mjs'], cwd: path.join(t.repo, '') });
  const { suiteRecordFile } = await tool('wait-job.mjs');
  assert.ok(await suiteRecordFile(here), 'the same test as any suite: the task\'s suite');
  assert.equal(await old.suiteCommandHere({ ...t.spec, args: [...sshHead, `cd /d ${t.there} && node --test lib.test.mjs | more`] }), null, 'only one plain command');
});
