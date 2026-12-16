// 2026-12-08 (owner, last fix part 2, C4; test 11 problem 7): "New caller places opened by a commit are listed to close
// before the remote checks start, not found by a failed remote run of 90 to 150 seconds."
import './safe-env.mjs';
import './neutral-git-config.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'pre-review.mjs');
const placesScript = path.join(path.dirname(script), 'places.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'last2-places-')));
const env = { ...process.env, SANAD_STATE_DIR: path.join(root, 'state') };
process.env.SANAD_STATE_DIR = env.SANAD_STATE_DIR;
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

// A repo with one web package whose eslint and tsc are tiny fakes that pass (as pre-review.test.mjs builds it).
function fixture() {
  const repo = fs.mkdtempSync(path.join(root, 'repo-'));
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (n, t) => { fs.mkdirSync(path.dirname(path.join(repo, n)), { recursive: true }); fs.writeFileSync(path.join(repo, n), t); };
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'core.autocrlf', 'false');
  write('web/package.json', '{"name":"web"}\n');
  write('web/tsconfig.app.json', '{}\n');
  write('web/.gitignore', 'node_modules/\n');
  write('web/node_modules/eslint/bin/eslint.js', "console.log('eslint ran'); process.exit(0);");
  write('web/node_modules/typescript/bin/tsc', "console.log('tsc ran'); process.exit(0);");
  write('web/src/a.ts', 'export const a = 1;\n');
  git('add', '-A'); git('commit', '-qm', 'base'); git('branch', 'base');
  write('web/src/a.ts', 'export const a = 2;\n');
  return { repo };
}
// The places list for `a`, its place left open, and a closed sibling record beside it.
function openList(repo) {
  const notes = fs.mkdtempSync(path.join(root, 'notes-'));
  const places = path.join(notes, 'places.md');
  const made = spawnSync(process.execPath, [placesScript, '--repo', repo, '--names', 'a', '--out', places], { encoding: 'utf8', windowsHide: true });
  assert.equal(made.status, 0, made.stdout + made.stderr);
  const siblings = path.join(notes, 'siblings.md');
  fs.writeFileSync(siblings, 'S1 · web/src/a.ts:1 · a — the same rule on another screen → P1\n\nJ1 · web/src/c.ts:1 · c — the same kind of job done before → reuse\n');
  return { notes, places, siblings };
}
const run = (repo, args) => spawnSync(process.execPath, [script, '--repo', repo, '--base', 'base', ...args], { encoding: 'utf8', env, windowsHide: true });

test('[C4] open places: lint and types do not start; FIX places names the places and the close command', () => {
  const { repo } = fixture();
  const { places, siblings } = openList(repo);
  const r = run(repo, ['--places', places, '--siblings', siblings]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /✗ places/);
  assert.doesNotMatch(r.stdout, /[✓✗] lint web|[✓✗] types web/, 'the slow checks did not run\n' + r.stdout);
  assert.match(r.stdout, /– lint web[^\n]*: skipped \(it starts when the places list passes\)/, r.stdout);
  assert.match(r.stdout, /– types web[^\n]*: skipped \(it starts when the places list passes\)/, r.stdout);
  const fix = /^FIX places: (P\d+(?:\.\.P\d+)?) open — close them, then run again: (node \S+places\.mjs"? --close \S+ --set "P<n>=C<k>") \(or "P<n>=none: <why>"\)$/m.exec(r.stdout);
  assert.ok(fix, 'the FIX places line\n' + r.stdout);
  assert.equal(fix[1], 'P1');
  // The printed command closes the place; the next run starts the slow checks.
  const close = spawnSync(process.execPath, [placesScript, '--close', places, '--set', 'P1=none: unchanged on purpose in this fixture'], { encoding: 'utf8', windowsHide: true });
  assert.equal(close.status, 0, close.stdout + close.stderr);
  const again = run(repo, ['--places', places, '--siblings', siblings]);
  assert.match(again.stdout, /✓ places/, again.stdout);
  assert.match(again.stdout, /✓ lint web/, again.stdout);
  assert.match(again.stdout, /✓ types web/, again.stdout);
  // [C9] each run left its start and end for the timer.
  const times = fs.readdirSync(path.join(env.SANAD_STATE_DIR, 'pre-review-runs')).map((n) => JSON.parse(fs.readFileSync(path.join(env.SANAD_STATE_DIR, 'pre-review-runs', n), 'utf8')));
  const mine = times.filter((t) => path.resolve(t.top) === path.resolve(repo));
  assert.equal(mine.length, 2);
  assert.deepEqual(mine.map((t) => t.ok).sort(), [false, true]);
  for (const t of mine) assert.ok(Date.parse(t.endedAt) >= Date.parse(t.startedAt));
});

test('[C4] open places: the test machine is not asked (no sync) before the places list passes', async () => {
  const { preReview } = await import('../scripts/pre-review.mjs');
  const { repo } = fixture();
  const { places, siblings } = openList(repo);
  let syncs = 0;
  // The remote host is outside the step: a fake sync that counts its calls and says the machine is down.
  const sync = () => { syncs++; return { ok: false, text: 'REMOTE-DOWN: pc2 does not answer' }; };
  const remote = { host: 'pc2', repo: '/srv/clone', node: '' };
  const r = await preReview({ repo, base: 'base', node: process.execPath, remote, sync, places, siblings, noCache: true });
  assert.equal(r.ok, false);
  assert.equal(syncs, 0, 'no remote part started\n' + r.text);
  assert.match(r.text, /^FIX places: P1 open — close them, then run again: /m, r.text);
});

test('openPlaces: a run of numbers is a range; a gap lists each', async () => {
  const { openPlaces } = await import('../scripts/pre-review.mjs');
  assert.equal(openPlaces('OPEN: P194 · a\nOPEN: P195 · b\nOPEN: P196 · c'), 'P194..P196');
  assert.equal(openPlaces('OPEN: P3 · a\nOPEN: P5 · b'), 'P3, P5');
  assert.equal(openPlaces('PLACES: 3 place(s), 0 open'), '');
});
