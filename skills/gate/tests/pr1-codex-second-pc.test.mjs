// 2026-12-12 (Codex review PR 109, F7, F8 and F9): the second PC is used only after the owner's own plain words in this
// task ask for it (PR 1 item 3).
//   F7: words that turn it down ("Avoid the second PC.", "skip", "instead of", Arabic negation) never turn it on.
//   F8: on a Codex host the task-date check read no log and let an earlier task's ask through; a check that cannot show
//       the words belong to this task refuses.
//   F9: when the source cannot be bound (a tracked submodule), the evidence tool skipped the permission check and still
//       started ssh; an ssh run is refused before it starts.
// Everything runs in temp folders: no real session log, state folder or host is read or written, and no real ssh runs.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { askSecondPc, OWNER_WORDS } from './second-pc-fixture.mjs';
// Static imports, so the red-proof tool sees which tests use them.
import * as pc from '../../../scripts/remote/second-pc.mjs';
import { runCommand } from '../scripts/evidence.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr1-codex-second-pc-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
const state = path.join(root, 'state'), projects = path.join(root, 'projects'), codex = path.join(root, 'codex');
for (const d of [state, projects, codex]) fs.mkdirSync(d, { recursive: true });
const emptyConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, '[user]\n\tname = Fixture\n\temail = fixture@example.invalid\n');
process.env.SANAD_STATE_DIR = state;
process.env.SANAD_PROJECTS_DIR = projects;
process.env.SANAD_CODEX_DIR = codex;
process.env.SANAD_CHECK_LOCK_DIR = path.join(root, 'locks');
process.env.GIT_CONFIG_GLOBAL = emptyConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.CLAUDE_CODE_SESSION_ID = '';
const env = () => ({ ...process.env });

let n = 0;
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
const slug = (p) => path.resolve(p).replace(/[^A-Za-z0-9]/g, '-');
function sessionLog(repo, rows) {
  const dir = path.join(projects, slug(repo));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'session-' + (++n) + '.jsonl');
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return file;
}
// A Codex CLI session of `repo` (note-check.mjs codexSession reads its first line's cwd).
function codexLog(repo, rows, name) {
  const dir = path.join(codex, 'sessions', '2026', '12', '12');
  fs.mkdirSync(dir, { recursive: true });
  const meta = { timestamp: new Date().toISOString(), type: 'session_meta', payload: { cwd: path.resolve(repo), source: 'cli' } };
  fs.writeFileSync(path.join(dir, `rollout-2026-12-12T00-00-00-${name}.jsonl`), [meta, ...rows].map((r) => JSON.stringify(r)).join('\n') + '\n');
}
const codexTyped = (text, at) => ({ ...(at === undefined ? {} : { timestamp: new Date(at).toISOString() }), type: 'event_msg', payload: { type: 'user_message', message: text } });
const typed = (text, at) => ({ type: 'user', message: { role: 'user', content: text }, timestamp: new Date(at).toISOString(), origin: { kind: 'human' } });
const sanad = (...args) => spawnSync(process.execPath, [path.join(scripts, 'sanad.mjs'), ...args], { encoding: 'utf8', windowsHide: true, env: env(), timeout: 120000 });
const before = (w, ms) => Date.parse(w.startedAt) - ms;
const after = (w, ms) => Date.parse(w.startedAt) + ms;
const record = (w) => path.join(w.notes, 'second-pc.json');

test('[codex 109 F7] words that turn the second PC down never turn it on, even when the owner typed them', () => {
  for (const words of [
    'Avoid the second PC.',
    'Skip the second PC for this task.',
    'Run it here instead of the second PC.',
    'No second PC for this task.',
    'Use this PC rather than the second PC.',
    'لا تستخدم pc2.',
    'بدون pc2.',
  ]) {
    assert.notEqual(pc.asksForSecondPc(words, 'pc2'), '', words);
    const w = work();
    sessionLog(w.repo, [typed(words, after(w, 1000))]);
    // 1.6.4 item 6: the second PC is on by default; the owner's own typed words that turn it down are saved as this
    // task's off record ("not on pc2"), never as an ask.
    const r = sanad('remote', '--repo', w.repo, '--words', words);
    assert.equal(r.status, 0, words + ': ' + r.stdout + r.stderr);
    assert.match(r.stdout, /^MODE: one PC — the owner said not on pc2 for this task; everything runs here$/m, words);
    assert.equal(JSON.parse(fs.readFileSync(record(w), 'utf8')).off, true, words);
    assert.deepEqual(pc.secondPc(w.repo), { on: false, host: 'pc2', why: 'owner-off' }, words);
  }
  // A plain ask still counts, in English and with the saved host's name.
  assert.equal(pc.asksForSecondPc(OWNER_WORDS, 'pc2'), '');
  assert.equal(pc.asksForSecondPc('استخدم pc2 لهذه المهمة.', 'pc2'), '');
});

test('[recheck 109 N17] "Use the second PC instead." typed in this task turns the second PC on; "instead of the second PC" still does not', () => {
  // The re-check's input: the owner types it in this task; the session log confirms it.
  const words = 'Use the second PC instead.';
  assert.equal(pc.asksForSecondPc(words, 'pc2'), '', words);
  const w = work();
  sessionLog(w.repo, [typed(words, after(w, 1000))]);
  const r = sanad('remote', '--repo', w.repo, '--words', words);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(pc.secondPc(w.repo).on, true, 'the second PC is on for this task');
  // "instead" alone, or "instead of" something that is not the second PC, asks for it.
  for (const yes of ['Instead, use the second PC.', 'Use pc2 instead.', 'Use the second PC instead of this PC.', 'Run the tests on the test machine instead of here.']) {
    assert.equal(pc.asksForSecondPc(yes, 'pc2'), '', yes);
  }
  // "instead of" the second PC (by any of its names) and every other negative word still turn it down.
  for (const no of ['Run it here instead of the second PC.', 'Instead of pc2, run here.', 'Use this PC instead of using the remote machine.',
    'Do not use the second PC instead.', 'Skip the second PC.', 'Use this PC rather than the second PC.', 'لا تستخدم pc2.']) {
    assert.notEqual(pc.asksForSecondPc(no, 'pc2'), '', no);
  }
});

test('[codex 109 F8] on a Codex host an ask that cannot be shown to belong to this task is refused', () => {
  // Task one asked for the second PC; task two (this one) said to run here. The old ask does not count.
  const w = work();
  codexLog(w.repo, [codexTyped(OWNER_WORDS, before(w, 10 * 60000)), codexTyped('Run locally.', before(w, 60000))], 'f8a');
  let r = sanad('remote', '--repo', w.repo, '--words', OWNER_WORDS);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stdout, /^REMOTE: not saved — /m);
  assert.equal(fs.existsSync(record(w)), false, 'the earlier task\'s ask saves nothing');
  assert.equal(pc.secondPc(w.repo).by, 'default', '1.6.4 item 6: nothing saved, so the task keeps the default');
  // Messages with no time: nothing shows when the words were typed, so nothing is saved.
  const t = work();
  codexLog(t.repo, [codexTyped(OWNER_WORDS)], 'f8b');
  r = sanad('remote', '--repo', t.repo, '--words', OWNER_WORDS);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.equal(fs.existsSync(record(t)), false, 'no time on the messages: nothing saved');
  // The ask typed in this task's own message, in the Codex log: saved.
  const ok = work();
  codexLog(ok.repo, [codexTyped('Fix the export.', before(ok, 10 * 60000)), codexTyped('Fix the login page. Use the second PC for this task.', before(ok, 30000))], 'f8c');
  r = sanad('remote', '--repo', ok.repo, '--words', OWNER_WORDS);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(pc.secondPc(ok.repo).on, true);
});

test('[codex 109 F9] an ssh run whose source cannot be bound is refused before ssh starts', async () => {
  const w = work();
  // A tracked submodule: the source tree cannot be captured.
  const sub = path.join(w.repo, 'tracked-sub');
  fs.mkdirSync(sub);
  execFileSync('git', ['init', '-q'], { cwd: sub, windowsHide: true });
  execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'x'], { cwd: sub, windowsHide: true });
  w.git('add', 'tracked-sub');
  // A program named ssh (Node under that name): it leaves a file behind if it starts.
  const ssh = path.join(root, process.platform === 'win32' ? 'ssh.exe' : 'ssh');
  fs.copyFileSync(process.execPath, ssh);
  if (process.platform !== 'win32') fs.chmodSync(ssh, 0o755);
  const marker = path.join(root, 'ssh-started');
  const out = path.join(root, 'evidence-out');
  const result = await runCommand({ executable: ssh, args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`, 'pc2', 'cd /d C:\\r\\App && dotnet test'], cwd: w.repo, outputRoot: out });
  assert.equal(result.status, 'failed');
  assert.equal(fs.existsSync(marker), false, 'ssh never started');
  assert.match(result.reason, /Submodule source cannot be bound/);
  assert.match(result.reason, /ssh/i);
  assert.equal(result.nativeExitCode, null);
});
