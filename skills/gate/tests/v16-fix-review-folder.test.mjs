import './safe-env.mjs';
// 2026-12-16 (Codex review of PR 114, family 52: review folder, items R3 and R4). The rule: the commands and the compose
// file come only from the reviewed commit's own folder: a heavy run starts in the reviewed worktree (--repo), and the
// compose file is the commit's own, read with git and handed to docker on its input, never a file of the working folder
// or of the second PC's shared clone. Docker is the test's own (v16-fix-fake-docker.mjs); no ssh is started.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tempRoot, cleanRoots, makeRepo, gitEnv } from './v16-fixture.mjs';
import { fakeDocker, COMPOSE } from './v16-fix-fake-docker.mjs';
import { servicesUp } from '../scripts/review-services.mjs';
import { runAtPlace } from '../scripts/review-place.mjs';

test.after(cleanRoots);
const here = path.dirname(fileURLToPath(import.meta.url));
const placeScript = path.join(here, '..', 'scripts', 'review-place.mjs');
const thisPc = { where: 'this-pc', host: '', line: 'PLACE: this PC — test' };

/** A repository whose compose file in the working folder differs from the committed one. */
function changedRepo() {
  const r = makeRepo('review-folder', { 'docker-compose.yml': COMPOSE });
  fs.writeFileSync(path.join(r.repo, 'docker-compose.yml'), 'services:\n  other:\n    image: mysql:8\n');
  return r;
}

test('R4: on this PC the compose file is the reviewed commit\'s, read with git, not the working folder\'s', () => {
  const r = changedRepo();
  const d = fakeDocker();
  const up = servicesUp({ notes: path.join(tempRoot('rf-notes'), 'notes'), id: 'pr-1', repo: r.repo, file: 'docker-compose.yml', run: d.run });
  assert.equal(up.ok, true, up.line);
  const c = d.calls.find((x) => x.words[0] === 'compose');
  assert.deepEqual(c.words.slice(0, 5), ['compose', '-p', c.words[2], '-f', '-'], 'the file goes on docker\'s input');
  assert.equal(c.input, COMPOSE, 'the committed text');
  assert.equal(c.cwd, r.repo, 'docker runs in the reviewed folder');
  // Round 4 (Codex check): relative paths beside the file, in a clean export of the reviewed commit (<tmp>/tree), never
  // the working folder; the export is removed after the start.
  const dir = c.words[c.words.indexOf('--project-directory') + 1];
  assert.equal(path.basename(dir), 'tree', 'relative paths beside the file, in the reviewed commit\'s export');
  assert.match(path.basename(path.dirname(dir)), /^sanad-review-export-/);
  assert.notEqual(path.resolve(dir), path.resolve(r.repo), 'not the working folder');
  assert.equal(fs.existsSync(dir), false, 'the export is removed after the start');
  assert.deepEqual(c.words.slice(-2), ['db', 'cache']);
});

test('R4: on the second PC the compose file is the reviewed commit\'s too, never the shared clone\'s path', () => {
  const r = changedRepo();
  const d = fakeDocker();
  const up = servicesUp({ notes: path.join(tempRoot('rf-notes'), 'notes'), id: 'pr-2', repo: r.repo, file: 'docker-compose.yml', thereFile: 'C:/r/App/docker-compose.yml', place: { where: 'second-pc', host: 'pc2' }, ask: () => ({ on: true, host: 'pc2' }), run: d.run });
  assert.equal(up.ok, true, up.line);
  const c = d.calls.find((x) => /^docker compose /.test(x.argv.at(-1)));
  // Its relative paths are read in the commit's own new folder there (owner decision 3), never in the shared clone.
  assert.match(c.argv.at(-1), /^docker compose -p (sanad-review-pr-2-[0-9a-f]{8}) -f - --project-directory \1 up /);
  assert.equal(c.input, COMPOSE);
  for (const x of d.calls) assert.ok(!x.argv.join(' ').includes('C:/r/App'), x.argv.join(' '));
});

test('R4: a compose file that is not in the reviewed commit starts nothing', () => {
  const r = makeRepo('review-folder', { 'README.md': '# app\n' });
  fs.writeFileSync(path.join(r.repo, 'docker-compose.yml'), COMPOSE);
  const d = fakeDocker();
  const up = servicesUp({ notes: path.join(tempRoot('rf-notes'), 'notes'), id: 'pr-3', repo: r.repo, file: 'docker-compose.yml', run: d.run });
  assert.equal(up.ok, false);
  assert.match(up.line, /could not be read from the reviewed commit/);
  assert.equal(d.calls.length, 0);
});

test('R3: a heavy run starts in the reviewed worktree, never in the caller\'s folder', async () => {
  const r = makeRepo('review-folder', { 'README.md': '# app\n' });
  const before = process.cwd();
  let at = '';
  try {
    const code = await runAtPlace(thisPc, ['npm', 'test'], { top: r.repo, say: () => {}, env: {}, runHeld: async () => { at = process.cwd(); return 0; } });
    assert.equal(code, 0);
  } finally { process.chdir(before); }
  assert.equal(fs.realpathSync.native(at), fs.realpathSync.native(r.repo));
});

test('s114-21: two heavy runs at once each start in their own reviewed worktree, never in the other\'s', async () => {
  const a = makeRepo('review-folder-a', { 'README.md': '# a\n' }), b = makeRepo('review-folder-b', { 'README.md': '# b\n' });
  const before = process.cwd();
  const at = {};
  // runHeld waits for the heavy-job lock before it starts the command; this one waits a little, then reads its folder.
  const held = (name) => async () => { await new Promise((r) => setTimeout(r, 30)); at[name] = process.cwd(); return 0; };
  try {
    await Promise.all([
      runAtPlace(thisPc, ['npm', 'test'], { top: a.repo, say: () => {}, env: {}, runHeld: held('a') }),
      runAtPlace(thisPc, ['npm', 'test'], { top: b.repo, say: () => {}, env: {}, runHeld: held('b') }),
    ]);
  } finally { process.chdir(before); }
  assert.equal(fs.realpathSync.native(at.a), fs.realpathSync.native(a.repo));
  assert.equal(fs.realpathSync.native(at.b), fs.realpathSync.native(b.repo));
});

test('R3: `review-place.mjs run --repo <worktree>` runs the command there, called from another folder', () => {
  const r = makeRepo('review-folder', { 'README.md': '# app\n' });
  const elsewhere = tempRoot('rf-elsewhere');
  const out = spawnSync(process.execPath, [placeScript, 'run', '--repo', r.repo, '--', process.execPath, '-e', 'require("fs").writeFileSync("where.txt", process.cwd())'], { cwd: elsewhere, env: gitEnv(), encoding: 'utf8', windowsHide: true, timeout: 60000 });
  assert.equal(out.status, 0, out.stderr);
  assert.ok(fs.existsSync(path.join(r.repo, 'where.txt')), 'the command ran in the worktree');
  assert.ok(!fs.existsSync(path.join(elsewhere, 'where.txt')), 'not in the caller\'s folder');
});
