// 2026-12-11 (owner, PR 1 item 3): "Sanad uses the second PC only when I type in plain English that I want it, and only
// for that task. Its name and address stay saved in the settings. Without that sentence all work runs on this PC, even
// when the settings name a second PC."
// These tests pin: a saved host alone runs everything here; `sanad.mjs remote --words` saves the ask only for the owner's
// own typed words of this task that name the second PC and do not turn it down; the record of an earlier task counts for
// nothing; every remote decision (second-pc.mjs, evidence.mjs, red-proof.mjs, the start line) reads that record; and the
// files copied to the second PC never import second-pc.mjs or notes.mjs statically.
// Everything runs in temp folders: no real session log, state folder or host is read or written, and no ssh runs.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { askSecondPc, OWNER_WORDS } from './second-pc-fixture.mjs';
// A static import (second-pc.mjs reads the environment only when called), so the red-proof tool sees which tests use it.
import * as pc from '../../../scripts/remote/second-pc.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const remoteDir = path.join(here, '..', '..', '..', 'scripts', 'remote');
const secondPcFile = path.join(remoteDir, 'second-pc.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr1-second-pc-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
const state = path.join(root, 'state'), projects = path.join(root, 'projects'), codex = path.join(root, 'codex');
for (const d of [state, projects, codex]) fs.mkdirSync(d, { recursive: true });
const emptyConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, '[user]\n\tname = Fixture\n\temail = fixture@example.invalid\n');
// The code under test, in this process and in its children, reads only these folders.
process.env.SANAD_STATE_DIR = state;
process.env.SANAD_PROJECTS_DIR = projects;
process.env.SANAD_CODEX_DIR = codex;
process.env.GIT_CONFIG_GLOBAL = emptyConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.CLAUDE_CODE_SESSION_ID = '';
const env = () => ({ ...process.env });

let n = 0;
/** A work folder with a commit, the second PC saved in its settings, and a task (not asked for yet). */
function work({ host = 'pc2', project = 'C:/r/App' } = {}) {
  const dir = path.join(root, 'case-' + (++n));
  const repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes');
  fs.mkdirSync(repo, { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q'); git('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(repo, 'app.js'), 'export const a = 1;\n');
  git('add', 'app.js'); git('commit', '-qm', 'base');
  if (host) git('config', 'sanad.remoteHost', host);
  if (project) git('config', 'sanad.remoteRepo', project);
  askSecondPc(repo, { state, notes, asked: false });
  const task = JSON.parse(fs.readFileSync(path.join(notes, 'task.json'), 'utf8'));
  return { dir, repo, notes, git, startedAt: task.startedAt };
}
// The owner's session log of this work folder, as transcriptCandidates finds it.
const slug = (p) => path.resolve(p).replace(/[^A-Za-z0-9]/g, '-');
function sessionLog(repo, rows) {
  const dir = path.join(projects, slug(repo));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'session-' + (++n) + '.jsonl');
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return file;
}
const typed = (text, at) => ({ type: 'user', message: { role: 'user', content: text }, timestamp: new Date(at).toISOString(), origin: { kind: 'human' } });
const toolResult = (text, at) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: text }] }, timestamp: new Date(at).toISOString() });
const said = (text, at) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, timestamp: new Date(at).toISOString() });
const sanad = (...args) => spawnSync(process.execPath, [path.join(scripts, 'sanad.mjs'), ...args], { encoding: 'utf8', windowsHide: true, env: env(), timeout: 120000 });
const hostCli = (repo) => spawnSync(process.execPath, [secondPcFile, 'host', repo], { encoding: 'utf8', windowsHide: true, env: env(), timeout: 60000 });
const before = (w, ms) => Date.parse(w.startedAt) - ms;
const after = (w, ms) => Date.parse(w.startedAt) + ms;

// 2026-12-20 (owner, 1.6.4 item 6): "pc2 by default. When pc2 is set up and reachable, heavy work goes there automatically,
// with no typed sentence ... The owner can still say "not on pc2" for a task." The tests below are changed to that rule.
test('[1.6.4 item 6] a saved host with a task and no words: the second PC is on by default; "not on pc2" turns it off', () => {
  const w = work();
  const on = pc.secondPc(w.repo);
  assert.deepEqual([on.on, on.host, on.by, on.words], [true, 'pc2', 'default', '']);
  assert.equal(pc.taskThere(w.repo).folder, on.folder);
  const r = hostCli(w.repo);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout, 'pc2\n');
  askSecondPc(w.repo, { state, notes: w.notes, off: true });
  assert.deepEqual(pc.secondPc(w.repo), { on: false, host: 'pc2', why: 'owner-off' });
  assert.equal(pc.taskThere(w.repo), null);
  const r1 = hostCli(w.repo);
  assert.equal(r1.status, 3, r1.stdout + r1.stderr);
  assert.equal(r1.stdout, 'NO-REMOTE: the owner said not to use the second PC in this task; run on this PC.\n');
  // No setting at all: its own line, same exit.
  const none = work({ host: '' });
  const r2 = hostCli(none.repo);
  assert.equal(r2.status, 3);
  assert.equal(r2.stdout, 'NO-REMOTE: no sanad.remoteHost is set; run on this PC.\n');
  // A folder with no task. 2026-12-22 (owner, 1.6.5): "The owner's own session without a task also uses it"; here only the
  // clone is missing (inside a test run none is made). A bot's session with no task keeps the old answer.
  const bare = path.join(root, 'bare');
  fs.mkdirSync(bare);
  execFileSync('git', ['init', '-q'], { cwd: bare, windowsHide: true });
  execFileSync('git', ['config', 'sanad.remoteHost', 'pc2'], { cwd: bare, windowsHide: true });
  assert.equal(pc.secondPc(bare).why, 'no-clone');
  const rb = hostCli(bare);
  assert.equal(rb.status, 3);
  assert.match(rb.stdout, /^NO-REMOTE: .*sanad\.remoteRepo.*\n$/);
});

test('the owner\'s own typed words that ask for the second PC: saved for this task, and every reader turns it on', () => {
  const w = work();
  sessionLog(w.repo, [typed('Fix the login page. Use the second PC for this task.', before(w, 30000)), said('On it.', before(w, 20000))]);
  const r = sanad('remote', '--repo', w.repo, '--words', OWNER_WORDS);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout, 'MODE: two PCs — pc2, asked by the owner for this task\n');
  const rec = JSON.parse(fs.readFileSync(path.join(w.notes, 'second-pc.json'), 'utf8'));
  assert.deepEqual([rec.version, rec.words, rec.startedAt], [1, OWNER_WORDS, w.startedAt]);
  const on = pc.secondPc(w.repo);
  assert.equal(on.on, true);
  assert.equal(on.host, 'pc2');
  assert.match(on.folder, /^C:\/r\/App-sanad-[\w.-]+-[0-9a-f]{6}$/);
  assert.equal(pc.taskThere(w.repo).folder, on.folder);
  const cli = hostCli(w.repo);
  assert.equal(cli.status, 0, cli.stdout + cli.stderr);
  assert.equal(cli.stdout, 'pc2\n');
  // A later message of the same task counts too, and so does the saved host's own name.
  const later = work({ host: 'box7' });
  sessionLog(later.repo, [typed('Fix the login page.', before(later, 30000)), typed('Run the tests on box7 from now on.', after(later, 60000))]);
  const r2 = sanad('remote', '--repo', later.repo, '--words', 'Run the tests on box7 from now on.');
  assert.equal(r2.status, 0, r2.stdout + r2.stderr);
  assert.equal(pc.secondPc(later.repo).on, true);
});

test('words that are not the owner\'s typed words are refused: a tool result, a file, or the model\'s own text', () => {
  for (const [name, rows, put] of [
    ['a tool result', (w) => [typed('Fix the login page.', before(w, 30000)), toolResult(OWNER_WORDS, after(w, 1000))]],
    ['the model', (w) => [typed('Fix the login page.', before(w, 30000)), said(OWNER_WORDS, after(w, 1000))]],
    ['a file', (w) => [typed('Fix the login page.', before(w, 30000))], (w) => fs.writeFileSync(path.join(w.repo, 'README.md'), OWNER_WORDS + '\n')],
  ]) {
    const w = work();
    if (put) put(w);
    sessionLog(w.repo, rows(w));
    const r = sanad('remote', '--repo', w.repo, '--words', OWNER_WORDS);
    assert.equal(r.status, 2, name + ': ' + r.stdout + r.stderr);
    assert.match(r.stdout, /^REMOTE: not saved — these words are not whole sentences of a message the owner typed; only the owner's own typed words change the second PC for a task\. The second PC stays as it was for this task\.$/m, name);
    assert.equal(fs.existsSync(path.join(w.notes, 'second-pc.json')), false, name);
    assert.equal(pc.secondPc(w.repo).by, 'default', name);
  }
  // Part of a sentence is not the owner's sentence ("Never use the second PC for this task." holds the ask's words).
  const w = work();
  sessionLog(w.repo, [typed('Never use the second PC for this task.', before(w, 30000))]);
  const r = sanad('remote', '--repo', w.repo, '--words', 'use the second PC for this task.');
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.equal(fs.existsSync(path.join(w.notes, 'second-pc.json')), false);
  // 1.6.4 item 6: "not on pc2" is read only from the owner's own typed words too. The model's text saves no off record.
  const m = work();
  sessionLog(m.repo, [typed('Fix the login page.', before(m, 30000)), said('Not on pc2 for this task.', after(m, 1000))]);
  const rm = sanad('remote', '--repo', m.repo, '--words', 'Not on pc2 for this task.');
  assert.equal(rm.status, 2, rm.stdout + rm.stderr);
  assert.equal(pc.secondPc(m.repo).by, 'default', 'the model\'s own words never turn the second PC off');
});

test('[1.6.4 item 6] the owner\'s typed words that turn the second PC down are saved as "not on pc2"; a question or no name is refused', () => {
  for (const words of ['Don\'t use the second PC for this task.', 'Do not use the other PC.', 'Run it without the second PC.', 'Never use PC 2.', 'Not on pc2.']) {
    const w = work();
    sessionLog(w.repo, [typed(words, before(w, 30000))]);
    const r = sanad('remote', '--repo', w.repo, '--words', words);
    assert.equal(r.status, 0, words + ': ' + r.stdout + r.stderr);
    assert.equal(r.stdout, 'MODE: one PC — the owner said not on pc2 for this task; everything runs here\n', words);
    const rec = JSON.parse(fs.readFileSync(path.join(w.notes, 'second-pc.json'), 'utf8'));
    assert.deepEqual([rec.off, rec.words, rec.startedAt], [true, words, w.startedAt], words);
    assert.deepEqual(pc.secondPc(w.repo), { on: false, host: 'pc2', why: 'owner-off' }, words);
  }
  for (const [words, why] of [
    ['Should we use the second PC?', /ask a question/],
    ['Use the fast machine for this task.', /do not name the second PC/],
  ]) {
    const w = work();
    sessionLog(w.repo, [typed(words, before(w, 30000))]);
    const r = sanad('remote', '--repo', w.repo, '--words', words);
    assert.equal(r.status, 2, words + ': ' + r.stdout + r.stderr);
    assert.match(r.stdout, why, words);
    assert.match(r.stdout, /The second PC stays as it was for this task\.$/m, words);
    assert.equal(pc.secondPc(w.repo).by, 'default', words);
  }
});

test('words the owner typed for an earlier task are not valid for this one; an earlier task\'s record counts for nothing', () => {
  const w = work();
  // The ask came two messages before the message that started this task.
  sessionLog(w.repo, [typed(OWNER_WORDS, before(w, 10 * 60000)), said('Done.', before(w, 9 * 60000)), typed('Now fix the login page.', before(w, 60000))]);
  const r = sanad('remote', '--repo', w.repo, '--words', OWNER_WORDS);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stdout, /^REMOTE: not saved — the owner typed these words before the message that started this task; an ask counts only for its own task\./m);
  assert.equal(fs.existsSync(path.join(w.notes, 'second-pc.json')), false);
  // A record left by an earlier task in the same notes folder (another start time) is not this task's: an earlier
  // "not on pc2" keeps nothing off now (1.6.4 item 6: the task has the default).
  const old = work();
  fs.writeFileSync(path.join(old.notes, 'second-pc.json'), JSON.stringify({ version: 1, words: 'Not on pc2.', off: true, at: before(old, 3600000), startedAt: new Date(before(old, 3600000)).toISOString() }));
  assert.equal(pc.secondPc(old.repo).by, 'default');
  // An off record with no words, or of another version, counts for nothing either.
  for (const rec of [{ version: 1, words: ' ', off: true, startedAt: old.startedAt }, { version: 2, words: 'Not on pc2.', off: true, startedAt: old.startedAt }]) {
    fs.writeFileSync(path.join(old.notes, 'second-pc.json'), JSON.stringify(rec));
    assert.equal(pc.secondPc(old.repo).by, 'default', JSON.stringify(rec));
  }
});

test('no setting or no task: the ask is not saved (exit 3) and says why', () => {
  const none = work({ host: '' });
  sessionLog(none.repo, [typed(OWNER_WORDS, before(none, 30000))]);
  const r = sanad('remote', '--repo', none.repo, '--words', OWNER_WORDS);
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stdout, /^REMOTE: not saved — no second PC is set/);
  assert.deepEqual([pc.secondPc(none.repo).on, fs.existsSync(path.join(none.notes, 'second-pc.json'))], [false, false], 'nothing turned on, nothing saved');
  const bare = path.join(root, 'bare-task');
  fs.mkdirSync(bare);
  execFileSync('git', ['init', '-q'], { cwd: bare, windowsHide: true });
  execFileSync('git', ['config', 'sanad.remoteHost', 'pc2'], { cwd: bare, windowsHide: true });
  const r2 = sanad('remote', '--repo', bare, '--words', OWNER_WORDS);
  // 2026-12-22 (owner, 1.6.5): with no task the words are his session's, after the same check: no message of his is there.
  assert.equal(r2.status, 2, r2.stdout + r2.stderr);
  assert.match(r2.stdout, /^REMOTE: not saved — no session log of the owner's messages could be read; .* The second PC stays as it was for this session\.$/m);
  assert.equal(pc.secondPc(bare).why, 'no-clone');
});

test('[1.6.4 item 6] the start of a task with a saved host says the heavy runs go there by default', () => {
  const dir = path.join(root, 'start');
  const repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes');
  fs.mkdirSync(repo, { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '-b', 'fix/x'); git('commit', '-q', '--allow-empty', '-m', 'fix(x): one');
  git('config', 'sanad.remoteHost', 'pc-other'); git('config', 'sanad.remoteRepo', 'C:/r/App');
  const r = sanad('start', '--repo', repo, '--notes', notes, '--engine', 'claude');
  assert.match(r.stdout, /^MODE: two PCs — heavy runs go to pc-other; this PC runs as before; by default \(the owner can say "not on pc-other" for this task; if it does not answer, the work runs here and one line says so\)$/m, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /MODE: one PC/);
  const got = pc.secondPc(repo, { notes });
  assert.deepEqual([got.on, got.by], [true, 'default'], 'the start line and the rule agree');
});

test('evidence and the proof: with the owner\'s "not on pc2" nothing is bound there and the proof runs here; by default both go there', async () => {
  const w = work({ project: 'C:/Users/Tester/source/repos/App' });
  const { remoteTarget } = await import(pathToFileURL(path.join(scripts, 'evidence.mjs')).href);
  const { taskOf } = await import(pathToFileURL(path.join(remoteDir, 'task-folder.mjs')).href);
  const there = taskOf(w.repo).folder.replace(/\//g, '\\');
  const ssh = process.platform === 'win32' ? 'ssh.exe' : 'ssh';
  const line = ['-o', 'BatchMode=yes', 'pc2', `cd /d ${there}\\Server && dotnet test`];
  assert.equal(remoteTarget(ssh, line, w.repo).host, 'pc2', '1.6.4 item 6: by default the run is bound there');
  askSecondPc(w.repo, { state, notes: w.notes, off: true });
  assert.equal(pc.taskThere(w.repo), null);
  assert.equal(remoteTarget(ssh, line, w.repo), null, '"not on pc2": no test machine to bind to');
  askSecondPc(w.repo, { state, notes: w.notes });
  assert.equal(pc.taskThere(w.repo).folder.replace(/\//g, '\\'), there, 'asked: the task folder there is the one the line names');
  assert.equal(remoteTarget(ssh, line, w.repo).host, 'pc2', 'asked: the run is bound there');

  // The proof: a saved host, "not on pc2": one line, and it runs here (here: --show-remote has nothing to show).
  const p = work({ host: 'pc-test', project: 'C:/r/repo' });
  askSecondPc(p.repo, { state, notes: p.notes, off: true, merged: true });
  fs.writeFileSync(path.join(p.repo, 'rule.cjs'), 'module.exports = { blocks: true };\n');
  fs.writeFileSync(path.join(p.repo, 'check.cjs'), 'process.exit(0);\n');
  fs.mkdirSync(path.join(p.repo, 'src'));
  fs.writeFileSync(path.join(p.repo, 'src', 'a.test.cjs'), "describe('form', () => {\n  it('saves nothing', () => {});\n});\n");
  p.git('add', '-A'); p.git('commit', '-qm', 'rule');
  const breaks = path.join(p.dir, 'breaks.json');
  fs.writeFileSync(breaks, JSON.stringify([{ name: 'x', file: 'rule.cjs', find: 'blocks: true', put: 'blocks: false', mustFail: ['saves nothing'] }]));
  const proof = () => spawnSync(process.execPath, [path.join(scripts, 'red-proof.mjs'), '--repo', p.repo, '--base', 'HEAD', '--breaks', breaks, '--show-remote', '--', process.execPath, 'check.cjs'], { encoding: 'utf8', windowsHide: true, env: env(), timeout: 120000 });
  const r = proof();
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stdout, /^RED-PROOF: this proof runs on this PC — pc-test is saved; the owner said not to use it in this task$/m);
  assert.match(r.stdout, /^RED-PROOF: this proof runs here \(.*the owner said not to use the second PC in this task.*\); there is no remote command to show\.$/m);
  askSecondPc(p.repo, { state, notes: p.notes });
  const asked = proof();
  assert.equal(asked.status, 0, asked.stdout + asked.stderr);
  assert.match(asked.stdout, /this runs: node C:\/r\/repo\/\.git\/sanad-proof\/red-proof\.mjs /);
  assert.doesNotMatch(asked.stdout, /did not ask|said not to/);
});

test('the files copied to the second PC never import second-pc.mjs or notes.mjs statically', async () => {
  const { proofScripts } = await import(pathToFileURL(path.join(scripts, 'red-proof.mjs')).href);
  const names = proofScripts(scripts);
  assert.ok(names.includes('cores.mjs') && names.includes('test-machine-lock.mjs'), names.join(', '));
  assert.ok(!names.includes('notes.mjs'), 'notes.mjs is not copied: ' + names.join(', '));
  const files = [...names.map((s) => path.join(scripts, s)), path.join(remoteDir, 'task-folder.mjs')];
  const staticImport = /^\s*(?:import|export)\b[^;]*?\bfrom\s+['"][^'"]*\b(?:second-pc|notes)\.mjs['"]/m;
  for (const file of files) assert.doesNotMatch(fs.readFileSync(file, 'utf8'), staticImport, path.basename(file));
  // The copy that needs the rule (red-proof.mjs) reaches second-pc.mjs by a dynamic import, and uses its secondPc.
  // 2026-12-22 (1.6.5): through remote-tools.mjs, which is copied too and gives null where the file is not there.
  assert.ok(names.includes('red-proof.mjs') && names.includes('remote-tools.mjs'), 'both are copied: ' + names.join(', '));
  assert.match(fs.readFileSync(path.join(scripts, 'red-proof.mjs'), 'utf8'), /const tools = await remoteTool\('second-pc\.mjs'\);/);
  assert.match(fs.readFileSync(path.join(scripts, 'remote-tools.mjs'), 'utf8'), /return fs\.existsSync\(url\) \? import\(url\.href\) : null;/);
  assert.equal(typeof pc.secondPc, 'function', 'red-proof.mjs calls second-pc.mjs\'s secondPc');
});
