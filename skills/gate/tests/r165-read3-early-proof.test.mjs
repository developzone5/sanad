import './safe-env.mjs';
import './neutral-git-config.mjs';
// 2026-12-22 (third read of 1.6.5; owner, 1.6.5 addition: "The long proof cannot start early by hand"): the ways past that
// refusal which were left, and what the question itself changed. The real tools in child processes, on temp repositories,
// notes folders, homes and state folders of this test's own. The test command leaves one line in a mark file each time it
// runs, so "nothing ran" is read there. The second PC is a stand-in: its sync is a script here that leaves a mark and fails.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { proofScripts } from '../scripts/red-proof.mjs';
import { redCheckOf } from '../scripts/early-proof.mjs';
import { askSecondPc } from './second-pc-fixture.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read3-early-')));
const slash = (p) => String(p).replace(/\\/g, '/');
const cases = [];
test.after(async () => {
  await Promise.all(cases.map((t) => t.run('--repo', t.repo, '--drop-copies').ended));
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const PROMISES = '# What this change promises\n- an order with no date shows No date | test: due.test.mjs, no date\n';
const testFile = (extra) => `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport fs from 'node:fs';\nimport { dueLabel } from '../src/due.mjs';\nfs.appendFileSync(process.env.RUN_MARK, 'ran\\n');\ntest('a date is shown', () => { assert.equal(dueLabel('1 May'), 'Due 1 May'); });\n${extra}`;
/** A started child: `ended` its { code, out }, `said(re)` settles once its output matches, or once it has ended. */
function start(args, opts) {
  const child = spawn(process.execPath, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], timeout: 240000, ...opts });
  let out = '';
  const asked = [], look = (over) => { for (const a of asked) if (over || a.re.test(out)) a.done(); };
  for (const s of [child.stdout, child.stderr]) s.setEncoding('utf8').on('data', (d) => { out += d; look(false); });
  const ended = new Promise((done) => { child.on('error', (e) => { out += e.message; }); child.on('close', (code) => { look(true); done({ code, out }); }); });
  return { child, ended, said: (re) => new Promise((done) => { asked.push({ re, done }); look(child.exitCode !== null); }) };
}

let made = 0;
/** A repository with one fix commit on a branch, and its Sanad task. */
async function setup() {
  const dir = path.join(root, `case-${++made}`), repo = path.join(dir, 'shop'), notes = path.join(dir, 'notes'), home = path.join(dir, 'home'), state = path.join(dir, 'state');
  for (const d of [path.join(repo, 'src'), path.join(repo, 'test'), notes, home, state]) fs.mkdirSync(d, { recursive: true });
  const mark = path.join(dir, 'ran.txt');
  const env = { ...process.env, HOME: home, USERPROFILE: home, SANAD_STATE_DIR: state, CLAUDE_CODE_SESSION_ID: '', RUN_MARK: mark };
  for (const k of ['SANAD_PROJECTS_DIR', 'SANAD_CODEX_DIR', 'NODE_TEST_CONTEXT', 'NODE_V8_COVERAGE', 'SANAD_MACHINE_HELD', 'SANAD_BESIDE', 'SANAD_CORES']) delete env[k];
  fs.writeFileSync(path.join(state, 'review-notes-since'), '2026-01-01T00:00:00.000Z\n');
  const git = (...a) => { const r = spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8', windowsHide: true, env }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const put = (file, text) => fs.writeFileSync(path.join(repo, file), text);
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  put('src/due.mjs', 'export const dueLabel = (d) => (d ? `Due ${d}` : "");\n'); put('test/due.test.mjs', testFile(''));
  git('add', 'src', 'test'); git('commit', '-q', '-m', 'base'); git('switch', '-qc', 'fix');
  put('src/due.mjs', 'export const dueLabel = (d) => (d ? `Due ${d}` : "No date");\n');
  put('test/due.test.mjs', testFile("test('an empty date shows No date', () => { assert.equal(dueLabel(''), 'No date'); });\n"));
  git('add', 'src', 'test'); git('commit', '-q', '-m', 'fix: no date');
  const broken = [{ name: 'no words', file: 'src/due.mjs', find: '"No date"', put: '"Nothing"', mustFail: ['an empty date shows No date'] }];
  const breaks = path.join(notes, 'breaks.json'), plan = path.join(dir, 'plan.json'), TEST = ['--', 'node', '--test', 'test/due.test.mjs'];
  fs.writeFileSync(breaks, JSON.stringify(broken)); fs.writeFileSync(plan, JSON.stringify({ green: true, breaks: broken }));
  const from = (file, args, more = {}) => start([file, ...args], { env: { ...env, ...more }, cwd: dir });
  const t = {
    dir, repo, notes, state, env, git, breaks, plan, TEST, from,
    run: (...args) => from(path.join(scripts, 'red-proof.mjs'), args),
    proof: (...extra) => from(path.join(scripts, 'red-proof.mjs'), ['--repo', repo, '--base', 'main', '--old', 'main', '--files', 'src/due.mjs', '--breaks', breaks, '--then-green', ...extra, ...TEST]),
    ran: () => { try { return fs.readFileSync(mark, 'utf8').split('\n').length - 1; } catch { return 0; } },
  };
  cases.push(t);
  const begun = await from(path.join(scripts, 'sanad.mjs'), ['start', '--repo', repo, '--notes', notes, '--base', 'main', '--engine', 'claude', '--side', 'tests', '--fix-files', 'src/due.mjs', ...TEST]).ended;
  assert.equal(begun.code, 0, begun.out);
  fs.writeFileSync(path.join(notes, 'promises.md'), PROMISES);
  /** The first review of HEAD passed with nothing to fix, its promise check too. */
  t.review = () => {
    const tree = git('rev-parse', 'HEAD^{tree}'), T = Date.now() - 60000, folder = path.join(home, '.claude', 'projects', fs.realpathSync.native(repo).replace(/[^A-Za-z0-9]/g, '-'));
    fs.writeFileSync(path.join(notes, 'review-pin.json'), JSON.stringify({ version: 1, pins: [{ commit: git('rev-parse', 'HEAD'), tree, kind: 'full', round: 1, seats: ['fresh eyes'], at: new Date(T).toISOString() }] }));
    fs.writeFileSync(path.join(notes, 'promise-breaker-receipt.json'), JSON.stringify({ tree, sha: crypto.createHash('sha256').update(PROMISES).digest('hex'), at: new Date().toISOString(), exit: 0, state: 'held', breaks: [] }));
    fs.mkdirSync(folder, { recursive: true });
    let at = T;
    fs.writeFileSync(path.join(folder, '21111111-2222-4333-8444-555555555555.jsonl'), [
      { type: 'user', message: { role: 'user', content: 'Show "No date" for an order with no date.' }, origin: { kind: 'human' }, userType: 'external' },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'a1', name: 'Agent', input: { subagent_type: 'sanad:independent-reviewer', description: 'review', prompt: `You are the independent reviewer — FRESH EYES (read-only). Read ${notes}/brief-fresh.md` } }] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a1', content: 'RECOMMEND: PASS\n\nNOTES:\nnone\nEND NOTES\n\nNOT VERIFIED: none' }] }, toolUseResult: { status: 'completed', agentId: 'a1', agentType: 'sanad:independent-reviewer' } },
    ].map((o) => JSON.stringify({ sessionId: 's', cwd: repo, timestamp: new Date(at += 1000).toISOString(), ...o })).join('\n') + '\n');
  };
  /** Another heavy job that holds `host` until end() is called. */
  t.busy = async (host) => {
    const file = path.join(dir, 'busy.mjs');
    fs.writeFileSync(file, `const { holdTestMachine, THIS_PC } = await import(${JSON.stringify(pathToFileURL(path.join(scripts, 'test-machine-lock.mjs')).href)});
const free = await holdTestMachine(${host ? JSON.stringify(host) : 'THIS_PC'}, 'check', 'other job', { alone: true });
process.stdin.on('end', () => free()).resume();
console.log('HELD');`);
    const job = from(file, []);
    await job.said(/HELD/);
    return { end: () => { job.child.stdin.end(); return job.ended; } };
  };
  return t;
}
const nothingRan = (t, r, why, name = '') => {
  assert.equal(r.code, 2, `${name}\n${r.out}`);
  assert.match(r.out, why, name);
  assert.match(r.out, /^RED-PROOF: REFUSED — nothing ran$/m, name);
  assert.equal(t.ran(), 0, `${name}: the test command never started`);
};
const NO_REVIEW = /^RED-PROOF: NOT STARTED — .*: no review has read this change yet\./m;

describe('the whole proof started by hand', { concurrency: 4 }, () => {
test('a plan with breaks beside --red-check runs no break', async () => {
  const t = await setup();
  nothingRan(t, await t.run('--repo', t.repo, '--local', '--plan', t.plan, '--red-check', ...t.TEST).ended, /^RED-PROOF: --red-check .* takes no --breaks/m);
});

test('without early-proof.mjs beside it the proof does not start, except the copy the second PC runs', async () => {
  const t = await setup();
  const copyTo = (dir) => { fs.mkdirSync(dir, { recursive: true }); for (const f of proofScripts(scripts)) fs.copyFileSync(path.join(scripts, f), path.join(dir, f)); return path.join(dir, 'red-proof.mjs'); };
  const lost = copyTo(path.join(t.dir, 'plugin', 'skills', 'gate', 'scripts')), sent = copyTo(path.join(t.repo, '.git', 'sanad-proof'));
  const whole = ['--repo', t.repo, '--base', 'main', '--old', 'main', '--files', 'src/due.mjs', '--breaks', t.breaks, '--then-green', ...t.TEST];
  const planned = ['--repo', t.repo, '--local', '--plan', t.plan, ...t.TEST], why = /^RED-PROOF: NOT STARTED — early-proof\.mjs is missing beside this file/m;
  nothingRan(t, await t.from(lost, whole).ended, why, 'a plugin that lost the file');
  nothingRan(t, await t.from(lost, planned).ended, why, 'the same, with a plan');
  nothingRan(t, await t.from(sent, whole).ended, why, 'the sent folder, with no plan');
  const there = await t.from(sent, planned).ended;
  assert.equal(there.code, 0, there.out);
  assert.match(there.out, /^RED-PROOF: PROVED ✓/m);
});

test('the question is about the folder the proof runs in, whatever stands before --repo', async () => {
  const t = await setup();
  const r = await t.run('--log', '--repo', t.repo, '--base', 'main', '--old', 'main', '--files', 'src/due.mjs', '--breaks', t.breaks, '--then-green', ...t.TEST).ended;
  nothingRan(t, r, NO_REVIEW);
  assert.doesNotMatch(r.out, /--log --repo/, 'the printed red check does not repeat the slip');
  // Read as red-proof.mjs reads them: the first place of a name, and the word after it.
  assert.equal(redCheckOf(['--parallel', '--repo', '/a', '--repo', '/b']).repo, '/a');
  assert.equal(redCheckOf(['--breaks', '--repo', '/a']).repo, '/a');
  assert.deepEqual([...redCheckOf(['--repo', '/a', '--log', '--local', '--old', 'main', '--', '--repo', '/c']).options], [['--repo', '/a'], ['--local', null], ['--old', 'main']]);
});

test('a refused proof writes nothing: the notes and the state folder are as they were', async () => {
  const t = await setup();
  // A saved size the finished change is far below: reading the facts to be printed would lower it.
  fs.writeFileSync(path.join(t.notes, 'size.json'), JSON.stringify({ version: 1, saved: 'big', why: 'a first guess' }) + '\n');
  fs.writeFileSync(path.join(t.notes, 'size.txt'), 'big\n');
  const all = () => Object.fromEntries([t.notes, t.state].flatMap((dir) => fs.readdirSync(dir, { recursive: true }).map((n) => path.join(dir, n)).filter((f) => fs.statSync(f).isFile()).map((f) => [slash(path.relative(t.dir, f)), fs.readFileSync(f, 'utf8')])));
  const before = all();
  nothingRan(t, await t.proof().ended, NO_REVIEW);
  assert.deepEqual(all(), before);
  // The step that may write it still does.
  const next = await t.from(path.join(scripts, 'sanad.mjs'), ['next', '--repo', t.repo, '--notes', t.notes]).ended;
  assert.equal(next.code, 0, next.out);
  assert.notEqual(fs.readFileSync(path.join(t.notes, 'size.txt'), 'utf8'), 'big\n', 'next measures the finished change');
});

test('a proof that waited for this PC asks again when the commit changed meanwhile', async () => {
  const t = await setup();
  t.review();
  const other = await t.busy('');
  const changed = t.proof();
  await changed.said(/TEST MACHINE: waiting for the other job run/);
  t.git('commit', '-q', '--allow-empty', '-m', 'fix: more');
  await other.end();
  nothingRan(t, await changed.ended, /: the last review read another commit than this one\./);
  // The same wait with the same code: it goes on.
  t.git('reset', '-q', '--soft', 'HEAD~1');
  const again = await t.busy(''), same = t.proof();
  await same.said(/TEST MACHINE: waiting for the other job run/);
  await again.end();
  const r = await same.ended;
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^RED-PROOF: PROVED ✓/m);
});

test('a proof that waited for the second PC asks again before it sends anything there', async () => {
  const t = await setup();
  t.review();
  const remote = path.join(t.dir, 'remote'), synced = path.join(t.dir, 'synced.txt');
  fs.mkdirSync(remote);
  fs.writeFileSync(path.join(remote, 'remote-sync.sh'), '#!/usr/bin/env bash\necho called > "$SYNC_OUT"\necho "FAILED: a stand-in"\nexit 1\n');
  t.git('config', 'sanad.remoteHost', 'pc-test'); t.git('config', 'sanad.remoteRepo', 'C:/r/repo');
  askSecondPc(t.repo, { state: t.state, notes: t.notes });
  const there = () => t.from(path.join(scripts, 'red-proof.mjs'), ['--repo', t.repo, '--base', 'main', '--old', 'main', '--files', 'src/due.mjs', '--breaks', t.breaks, '--then-green', ...t.TEST],
    { NODE_TEST_CONTEXT: 'child-v8', SANAD_REMOTE_DIR: remote, SYNC_OUT: synced, SANAD_TEST_LOAD_THERE: '10', SANAD_TEST_LOAD_HERE: '10' });
  const other = await t.busy('pc-test'), changed = there();
  await changed.said(/TEST MACHINE: waiting for the other job run/);
  t.git('commit', '-q', '--allow-empty', '-m', 'fix: more');
  await other.end();
  nothingRan(t, await changed.ended, /: the last review read another commit than this one\./);
  assert.equal(fs.existsSync(synced), false, 'nothing was sent');
  // The same code: it is sent.
  t.git('reset', '-q', '--soft', 'HEAD~1');
  await there().ended;
  assert.equal(fs.existsSync(synced), true);
});
});
