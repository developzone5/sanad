// 2026-12-15 (owner, 1.5.0 item 45): "a walk for 45 where the second task on the same repo reads no setup files that did
// not change." Two tasks on one throwaway repository, each started with `sanad.mjs start`. Between them one setup file
// (the compose file) changes and is committed. The second task re-learns only the fact that came from that file, reads
// no other setup file, and its TASK REPORT says which facts were reused and which were learned again, and why.
// The reads are counted, never timed: by the list each start records in <notes>/project-facts.json, and by a reader
// handed to refreshFacts that writes down every file it is asked for.
// project-facts.mjs is new in 1.5.0: each test imports it itself, so each test (not the file) fails on the code before.
// Every folder is a temp folder (state, HOME, global git config); no real session folder is written.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SANAD = fileURLToPath(new URL('../scripts/sanad.mjs', import.meta.url));
const roots = [];
test.after(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); });

function fixture() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-facts-walk-')));
  roots.push(root);
  const repo = path.join(root, 'repo'), state = path.join(root, 'state'), home = path.join(root, 'home');
  for (const d of [repo, state, home]) fs.mkdirSync(d);
  const globalConfig = path.join(root, 'gitconfig');
  fs.writeFileSync(globalConfig, '');
  const env = { ...process.env, HOME: home, USERPROFILE: home, GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: state, SANAD_ACCOUNT_MODELS: 'fable,opus,sonnet' };
  for (const k of Object.keys(env)) if (k.startsWith('SANAD_') && !['SANAD_STATE_DIR', 'SANAD_ACCOUNT_MODELS'].includes(k)) delete env[k];
  delete env.CLAUDE_CODE_SESSION_ID;
  const git = (...a) => execFileSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (rel, body) => { fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true }); fs.writeFileSync(path.join(repo, rel), body); };
  const commit = (msg) => { git('add', '-A'); git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', msg); };
  git('init', '-q', '-b', 'staging');
  write('package.json', JSON.stringify({ name: 'walk', scripts: { test: 'node --test tests' } }, null, 2) + '\n');
  write('compose.yaml', 'services:\n  db:\n    image: postgres:16\n');
  write('tests/helpers/db.mjs', 'export function makeDb() { return {}; }\nexport const seedUsers = [];\n');
  write('tests/a.test.mjs', "import test from 'node:test';\ntest('a', () => {});\n");
  write('src/app.mjs', 'export const app = 1;\n');
  commit('one');
  git('checkout', '-q', '-b', 'feat');
  const start = (notes) => {
    const r = spawnSync(process.execPath, [SANAD, 'start', '--repo', repo, '--notes', notes], { cwd: repo, env, encoding: 'utf8', windowsHide: true });
    return { code: r.status, out: String(r.stdout || '') + String(r.stderr || '') };
  };
  return { root, repo, state, env, write, commit, start };
}
const used = (notes) => JSON.parse(fs.readFileSync(path.join(notes, 'project-facts.json'), 'utf8'));
// Runs `fn` with this test's env in this process (refreshFacts and taskReport read SANAD_STATE_DIR when called).
async function withEnv(env, fn) {
  const saved = { ...process.env };
  for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k];
  Object.assign(process.env, env);
  try { return await fn(); } finally { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); }
}

test('[item 45] the walk: the second task on the same repo reads no setup file that did not change, and re-learns only the fact whose file changed', async () => {
  const f = fixture();
  const n1 = path.join(f.root, 'notes-1'), n2 = path.join(f.root, 'notes-2');

  // Task 1: nothing is saved yet, so every fact is learned, from its files.
  const t1 = f.start(n1);
  assert.equal(t1.code, 0, t1.out);
  assert.match(t1.out, /^FACT test-command: npm test \(from package\.json scripts\.test\) — learned again: first time$/m);
  assert.match(t1.out, /^FACT service-start: docker compose -f compose\.yaml up -d \(db\) — learned again: first time$/m);
  assert.match(t1.out, /^FACT test-helpers: tests\/helpers\/db\.mjs \(makeDb, seedUsers\) — learned again: first time$/m);
  const u1 = used(n1);
  assert.deepEqual(u1.learned.map((l) => [l.name, l.why]), [['test-command', 'first time'], ['service-start', 'first time'], ['test-helpers', 'first time']]);
  for (const file of ['package.json', 'compose.yaml', 'tests/helpers/db.mjs']) assert.ok(u1.read.includes(file), `task 1 read ${file}: ${u1.read}`);
  // The facts live in the state folder, never in the repository.
  const saved = fs.readdirSync(path.join(f.state, 'project-facts')).filter((n) => n.endsWith('.json'));
  assert.equal(saved.length, 1, String(saved));
  const record = JSON.parse(fs.readFileSync(path.join(f.state, 'project-facts', saved[0]), 'utf8'));
  for (const name of ['test-command', 'service-start', 'test-helpers']) {
    assert.match(record.facts[name].commit, /^[0-9a-f]{40}$/, `${name} keeps the commit it was verified on`);
    assert.match(record.facts[name].verifiedAt, /^\d{4}-\d{2}-\d{2}T/, `${name} keeps the ISO date`);
  }
  assert.match(record.facts['service-start'].sources['compose.yaml'], /^[0-9a-f]{40}$/, 'each source file keeps its git blob at HEAD');
  assert.equal(fs.existsSync(path.join(f.repo, '.sanad')), false);

  // Between the tasks: only the compose file changes, and is committed.
  f.write('compose.yaml', 'services:\n  db:\n    image: postgres:16\n  cache:\n    image: redis:7\n');
  f.commit('two');

  // Task 2: one fact is learned again, from the one changed file; nothing else is read.
  const t2 = f.start(n2);
  assert.equal(t2.code, 0, t2.out);
  const u2 = used(n2);
  assert.deepEqual(u2.read, ['compose.yaml'], 'task 2 reads only the setup file that changed');
  assert.deepEqual(u2.reused.filter((n) => n !== 'suite-duration'), ['test-command', 'test-helpers']);
  assert.deepEqual(u2.learned, [{ name: 'service-start', why: 'a source file changed: compose.yaml' }]);
  assert.match(t2.out, /^FACT service-start: docker compose -f compose\.yaml up -d \(db, cache\) — learned again: a source file changed: compose\.yaml$/m);
  assert.match(t2.out, /^FACT test-command: npm test \(from package\.json scripts\.test\) — reused, verified on [0-9a-f]{7} \d{4}-\d{2}-\d{2}$/m);
  assert.match(t2.out, /^FACT test-helpers: tests\/helpers\/db\.mjs \(makeDb, seedUsers\) — reused, verified on [0-9a-f]{7} \d{4}-\d{2}-\d{2}$/m);

  // The task report names the facts reused and the ones learned again, with why.
  await withEnv(f.env, async () => {
    const { taskReport } = await import('../scripts/sanad-timer.mjs');
    const report = taskReport(n2).split('\n');
    assert.ok(report.includes('TASK REPORT: project facts — reused: test-command, test-helpers · learned again: service-start (a source file changed: compose.yaml) · not known yet: suite-duration'), report.join('\n'));
  });
});

test('[item 45] the walk, counted by an injected reader: the second task asks for the changed file only', async () => {
  const f = fixture();
  await withEnv(f.env, async () => {
    // The code before item 45 has no project-facts.mjs: the test then fails on this assertion, not on a missing module.
    let m = {};
    try { m = await import('../scripts/project-facts.mjs'); } catch { /* the code before item 45 */ }
    assert.equal(typeof m.refreshFacts, 'function', 'project-facts.mjs (item 45) gives refreshFacts');
    const { refreshFacts } = m;
    const reads = [];
    const reader = (file) => { reads.push(path.relative(f.repo, file).replace(/\\/g, '/')); return fs.readFileSync(file, 'utf8'); };
    const first = refreshFacts({ repo: f.repo, reader });
    assert.deepEqual(first.learned.map((l) => l.name), ['test-command', 'service-start', 'test-helpers']);
    assert.ok(reads.includes('package.json') && reads.includes('compose.yaml') && reads.includes('tests/helpers/db.mjs'), String(reads));

    // A second task with nothing changed reads no file at all.
    reads.length = 0;
    const same = refreshFacts({ repo: f.repo, reader });
    assert.deepEqual(reads, [], 'nothing changed: no setup file is read');
    assert.deepEqual(same.learned, []);

    // A helper changes: only the helper fact is learned again, from the helper alone.
    f.write('tests/helpers/db.mjs', 'export function makeDb() { return {}; }\nexport function resetDb() {}\n');
    f.commit('helper');
    reads.length = 0;
    const next = refreshFacts({ repo: f.repo, reader });
    assert.deepEqual([...new Set(reads)], ['tests/helpers/db.mjs']);
    assert.deepEqual(next.learned, [{ name: 'test-helpers', why: 'a source file changed: tests/helpers/db.mjs' }]);
    assert.deepEqual(next.facts['test-helpers'].value.files, [{ file: 'tests/helpers/db.mjs', names: ['makeDb', 'resetDb'] }]);
  });
});
