// 2026-12-15 (owner, 1.5.0 item 45): "these facts are saved once per repository, outside the repository, each with the
// commit and date it was verified on, and reused at the start of the next task. A fact is checked again only when the
// files it came from changed, or when using it fails." project-facts.mjs, its cases beside the walk
// (v15-project-facts-walk.test.mjs): a use that failed, an uncommitted edit (not certain), a new helper file, the suite's
// time read from item 41's job times (not copied), and a state folder inside the repository (nothing written there).
// project-facts.mjs is new in 1.5.0: each test imports it itself, so each test (not the file) fails on the code before.
// Every folder is a temp folder; the env of this process is set per test and put back after it.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const FACTS = fileURLToPath(new URL('../scripts/project-facts.mjs', import.meta.url));
// The code before item 45 has no project-facts.mjs: the test then fails on this assertion, not on a missing module.
const load = async () => {
  let m = {};
  try { m = await import('../scripts/project-facts.mjs'); } catch { /* the code before item 45 */ }
  assert.equal(typeof m.refreshFacts, 'function', 'project-facts.mjs (item 45) gives refreshFacts');
  return m;
};
const roots = [];
test.after(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); });

function fixture({ stateInside = false } = {}) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-facts-')));
  roots.push(root);
  const repo = path.join(root, 'repo'), home = path.join(root, 'home');
  const state = stateInside ? path.join(repo, 'state') : path.join(root, 'state');
  for (const d of [repo, home]) fs.mkdirSync(d);
  const globalConfig = path.join(root, 'gitconfig');
  fs.writeFileSync(globalConfig, '');
  const env = { ...process.env, HOME: home, USERPROFILE: home, GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: state };
  for (const k of Object.keys(env)) if (k.startsWith('SANAD_') && k !== 'SANAD_STATE_DIR') delete env[k];
  const git = (...a) => execFileSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (rel, body) => { fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true }); fs.writeFileSync(path.join(repo, rel), body); };
  const commit = (msg) => { git('add', '-A'); git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', msg); };
  git('init', '-q', '-b', 'staging');
  if (stateInside) write('.gitignore', 'state/\n');
  write('package.json', JSON.stringify({ name: 'facts', scripts: { test: 'vitest run' } }, null, 2) + '\n');
  write('docker-compose.yml', 'services:\n  db:\n    image: postgres:16\n');
  write('tests/helpers/db.mjs', 'export function makeDb() {}\n');
  write('tests/a.test.mjs', 'x\n');
  commit('one');
  return { root, repo, state, env, write, commit, git };
}
async function withEnv(env, fn) {
  const saved = { ...process.env };
  for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k];
  Object.assign(process.env, env);
  try { return await fn(); } finally { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); }
}
const recorder = (repo) => {
  const reads = [];
  return { reads, reader: (file) => { reads.push(path.relative(repo, file).replace(/\\/g, '/')); return fs.readFileSync(file, 'utf8'); } };
};

test('[item 45] a fact whose use failed (the command could not start) is learned again, from its own files only', async () => {
  const f = fixture();
  await withEnv(f.env, async () => {
    const { refreshFacts, noteUse } = await load();
    refreshFacts({ repo: f.repo });
    // A test that fails is not a failed use: the fact stays.
    assert.equal(noteUse({ cwd: f.repo, executable: 'npm', args: ['test'], receipt: { status: 'failed', reason: null, nativeExitCode: 1 } }), '');
    // Another command that could not start does not touch the test command's fact.
    assert.equal(noteUse({ cwd: f.repo, executable: 'make', args: ['lint'], receipt: { status: 'failed', reason: 'Could not start process: ENOENT', nativeExitCode: null } }), '');
    const { reads, reader } = recorder(f.repo);
    assert.deepEqual(refreshFacts({ repo: f.repo, reader }).learned, []);
    // The saved test command could not start: it is marked stale, and the next start learns it again.
    const line = noteUse({ cwd: f.repo, executable: 'npm', args: ['test', '--', 'tests/a.test.mjs'], receipt: { status: 'failed', reason: 'Could not start process: ENOENT', nativeExitCode: null } });
    assert.match(line, /^FACTS: the saved test-command fact could not be used \(the command could not start: ENOENT\): learned again at the next task start$/);
    const again = refreshFacts({ repo: f.repo, reader });
    assert.deepEqual(again.learned, [{ name: 'test-command', why: 'use failed: the command could not start: ENOENT' }]);
    assert.deepEqual([...new Set(reads)], ['package.json'], 'only the test command\'s files are read again');
    // Learned again, it is reused at the next start.
    assert.deepEqual(refreshFacts({ repo: f.repo }).learned, []);
    // The shell's own "command not found" (exit 127) through bash -c counts the same; so does a hand mark.
    assert.match(noteUse({ cwd: f.repo, executable: 'bash', args: ['-lc', 'docker compose -f docker-compose.yml up -d'], receipt: { status: 'failed', reason: null, nativeExitCode: 127 } }), /service-start fact could not be used \(the command was not found or not runnable \(exit 127\)\)/);
    const cli = spawnSync(process.execPath, [FACTS, 'stale', '--repo', f.repo, '--fact', 'test-helpers', '--why', 'the helper moved'], { env: f.env, encoding: 'utf8', windowsHide: true });
    assert.equal(cli.status, 0, cli.stderr);
    assert.match(cli.stdout, /^FACTS: test-helpers marked stale — learned again at the next task start$/m);
    assert.deepEqual(refreshFacts({ repo: f.repo }).learned.map((l) => [l.name, l.why]), [['service-start', 'use failed: the command was not found or not runnable (exit 127)'], ['test-helpers', 'use failed: the helper moved']]);
  });
});

test('[item 45] not certain is learned again: an uncommitted edit, a fact learned from uncommitted files, a new helper file', async () => {
  const f = fixture();
  await withEnv(f.env, async () => {
    const { refreshFacts } = await load();
    refreshFacts({ repo: f.repo });
    // An uncommitted edit of a source file: its blob at HEAD is the same, but the file is not; learned again.
    f.write('package.json', JSON.stringify({ name: 'facts', scripts: { test: 'jest' } }, null, 2) + '\n');
    const dirty = refreshFacts({ repo: f.repo });
    assert.deepEqual(dirty.learned, [{ name: 'test-command', why: 'a source file changed: package.json (not committed)' }]);
    // Learned from an uncommitted file, the fact is never reused as it is: learned again until the file is committed.
    assert.deepEqual(refreshFacts({ repo: f.repo }).learned.map((l) => l.name), ['test-command']);
    assert.match(refreshFacts({ repo: f.repo }).learned[0].why, /^not certain: it was learned from uncommitted files \(package\.json\)$/);
    f.commit('jest');
    const committed = refreshFacts({ repo: f.repo });
    assert.deepEqual(committed.learned.map((l) => l.name), ['test-command']);
    assert.deepEqual(refreshFacts({ repo: f.repo }).learned, [], 'committed and learned: reused');
    // A new helper file (no file it was learned from changed, but the set of files did).
    f.write('tests/helpers/http.mjs', 'export function client() {}\n');
    f.commit('helper');
    const added = refreshFacts({ repo: f.repo });
    assert.deepEqual(added.learned, [{ name: 'test-helpers', why: 'a source file changed: tests/helpers/http.mjs' }]);
    assert.deepEqual(added.facts['test-helpers'].value.files.map((h) => h.file), ['tests/helpers/db.mjs', 'tests/helpers/http.mjs']);
    // A new test file is not a helper: nothing is learned again.
    f.write('tests/b.test.mjs', 'y\n');
    f.commit('test');
    assert.deepEqual(refreshFacts({ repo: f.repo }).learned, []);
  });
});

test('[item 45] the suite\'s time is read from the job times where item 41 keeps it, never copied into the facts record', async () => {
  const f = fixture();
  await withEnv(f.env, async () => {
    const { refreshFacts, factLines, factsFile } = await load();
    const { saveRun } = await import('../scripts/wait-status.mjs');
    const { repoKey } = await import('../scripts/project.mjs');
    const none = refreshFacts({ repo: f.repo });
    assert.deepEqual(none.unknown, ['suite-duration']);
    assert.ok(factLines(none).includes('FACT suite-duration: not known yet — no passing full suite recorded in this repository'), factLines(none).join('\n'));
    const key = repoKey(f.repo).key;
    assert.equal(saveRun(key, 'suite', { ms: 4 * 60000, startedAt: '2026-12-14T10:00:00.000Z', endedAt: '2026-12-14T10:04:00.000Z', exit: 0, id: 'x' }), true);
    const known = refreshFacts({ repo: f.repo });
    assert.ok(known.reused.includes('suite-duration'));
    assert.ok(factLines(known).includes('FACT suite-duration: 4 min (the last passing full suite, ended 2026-12-14; from the job times) — reused'), factLines(known).join('\n'));
    const record = JSON.parse(fs.readFileSync(factsFile(key), 'utf8'));
    assert.deepEqual(Object.keys(record.facts).sort(), ['service-start', 'test-command', 'test-helpers'], 'no copy of the suite time');
  });
});

test('[item 45] a state folder inside the repository: nothing is written there, every fact is learned, and the line says why', async () => {
  const f = fixture({ stateInside: true });
  await withEnv(f.env, async () => {
    const { refreshFacts, factLines } = await load();
    const r = refreshFacts({ repo: f.repo });
    assert.equal(r.saved, false);
    assert.equal(fs.existsSync(path.join(f.state, 'project-facts')), false, 'no facts folder inside the repository');
    assert.equal(factLines(r)[0], 'FACTS: not saved — the Sanad state folder is inside the repository; set SANAD_STATE_DIR to a folder outside it');
    assert.deepEqual(refreshFacts({ repo: f.repo }).learned.map((l) => l.why), ['first time', 'first time', 'first time']);
  });
});
