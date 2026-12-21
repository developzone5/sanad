import './safe-env.mjs';
// 2026-12-16 (owner, family 54, the proof's part): the proof chooses where it runs before it holds or syncs the second
// PC (place-run.mjs placeRun, measured load of both PCs), says it in one PLACED line, and keeps that line in its run
// record (run-record.mjs, read by sanad-timer.mjs). A test never reads a real PC's load: under the test runner the
// load is a stand-in (SANAD_TEST_LOAD_HERE, SANAD_TEST_LOAD_THERE). A stand-in remote-sync.sh writes that it was called
// and fails: no ssh, no second PC, nothing is sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { askSecondPc } from './second-pc-fixture.mjs';
import { loadHereNow, loadThere } from '../scripts/place-run.mjs';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'red-proof.mjs');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-proof-place-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const gitConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(gitConfig, ['[user]', '\tname = Fixture', '\temail = fixture@example.invalid', ''].join('\n'));

let n = 0;
function setup({ second = true, sync = 'echo "FAILED: a stand-in"\nexit 1' } = {}) {
  const at = path.join(root, `case-${++n}`);
  const repo = path.join(at, 'repo');
  const state = path.join(at, 'state');
  fs.mkdirSync(repo, { recursive: true });
  const base = { ...process.env, SANAD_STATE_DIR: state, GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1' };
  for (const k of ['SANAD_TEST_LOAD_HERE', 'SANAD_TEST_LOAD_THERE']) delete base[k];
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env: base }).trim();
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(repo, 'check.cjs'), 'process.exit(0);\n');
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  git('add', '--all'); git('commit', '-qm', 'base');
  git('checkout', '-q', '-b', 'task');
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 2;\n');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'src', 'a.test.cjs'), "describe('app', () => {\n  it('is two', () => {});\n});\n");
  git('add', '--all'); git('commit', '-qm', 'fix');
  if (second) {
    for (const [k, v] of [['sanad.remoteHost', 'pc-test'], ['sanad.remoteRepo', 'C:/r/repo']]) git('config', k, v);
    askSecondPc(repo, { state });
  }
  const dir = path.join(at, 'remote');
  fs.mkdirSync(dir, { recursive: true });
  const synced = path.join(at, 'synced.txt');
  fs.writeFileSync(path.join(dir, 'remote-sync.sh'), `#!/usr/bin/env bash\necho called > "$SYNC_OUT"\n${sync}\n`);
  const run = (load = {}) => spawnSync(process.execPath, [script, '--repo', repo, '--base', 'main', '--old', 'main', '--files', 'app.cjs', '--then-green', '--strict-tests', '--timeout-min', '3', '--',process.execPath, 'check.cjs'],
    { cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 120000, env: { ...base, SANAD_REMOTE_DIR: dir, SYNC_OUT: synced, ...load } });
  const records = () => {
    const runs = path.join(state, 'proof', 'runs');
    return fs.existsSync(runs) ? fs.readdirSync(runs).map((f) => JSON.parse(fs.readFileSync(path.join(runs, f), 'utf8'))) : [];
  };
  return { run, synced: () => fs.existsSync(synced), records };
}

test('[F54] under the test runner a PC\'s load is the stand-in, never the real one', () => {
  const keep = { here: process.env.SANAD_TEST_LOAD_HERE, there: process.env.SANAD_TEST_LOAD_THERE };
  try {
    process.env.SANAD_TEST_LOAD_HERE = '33';
    assert.equal(loadHereNow(), 33);
    delete process.env.SANAD_TEST_LOAD_HERE;
    assert.equal(loadHereNow(), 0, 'no stand-in: this PC counts as idle in a test, its real load is not read');
    process.env.SANAD_TEST_LOAD_THERE = '91';
    assert.deepEqual(loadThere(['sanad-no-such-host.invalid']), { answered: true, cpu: 91 });
    process.env.SANAD_TEST_LOAD_THERE = 'none';
    assert.deepEqual(loadThere(['sanad-no-such-host.invalid']), { answered: false, cpu: null });
  } finally {
    for (const [k, v] of [['SANAD_TEST_LOAD_HERE', keep.here], ['SANAD_TEST_LOAD_THERE', keep.there]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

// 1.6.4 item 3: a busy second PC that answers takes the proof; only one that does not answer sends it here.
test('[F54, 1.6.4 item 3] a second PC that does not answer sends the proof to this PC before any sync, with one PLACED line kept in its run record', () => {
  const f = setup();
  const r = f.run({ SANAD_TEST_LOAD_THERE: 'none', SANAD_TEST_LOAD_HERE: '10' });
  const out = r.stdout + r.stderr;
  assert.match(out, /^RED-PROOF: PLACED: this PC — pc-test does not answer; this PC has room$/m, out);
  assert.equal(f.synced(), false, 'the second PC was synced although the proof was placed here');
  const rec = f.records();
  assert.equal(rec.length, 1, out);
  assert.equal(rec[0].placed, 'this PC — pc-test does not answer; this PC has room');
});

test('[1.6.4 item 3] a busy second PC that answers still gets the proof, beside its other runs', () => {
  const f = setup();
  const r = f.run({ SANAD_TEST_LOAD_THERE: '95', SANAD_TEST_LOAD_HERE: '10' });
  const out = r.stdout + r.stderr;
  assert.match(out, /^RED-PROOF: PLACED: pc-test — pc-test is busy \(CPU 95%\), and it answers, so the run goes there beside the others/m, out);
  assert.equal(f.synced(), true, 'the proof placed on the second PC never reached its sync');
});

test('[F54] a second PC that is not busy gets the proof, and the PLACED line says why', () => {
  const f = setup();
  const r = f.run({ SANAD_TEST_LOAD_THERE: '20', SANAD_TEST_LOAD_HERE: '10' });
  const out = r.stdout + r.stderr;
  assert.match(out, /^RED-PROOF: PLACED: pc-test — pc-test is not busy \(CPU 20%\)$/m, out);
  assert.equal(f.synced(), true, 'the proof placed on the second PC never reached its sync');
});

test('[F54] with no second PC the run record still says where the proof ran and why', () => {
  const f = setup({ second: false });
  const r = f.run();
  const rec = f.records();
  assert.equal(rec.length, 1, r.stdout + r.stderr);
  assert.equal(rec[0].placed, 'this PC — no second PC for this task');
  assert.equal(f.synced(), false);
});

// Round 4 (r4-runs): placeRun found both PCs full at its hard limit ('none', its STOPPED line said): the proof stops there,
// exit 2, before it holds or syncs the second PC. A stand-in place-run.mjs (a module hook in the proof's process only)
// answers 'none' at once, as the real one does after 90 min.
test('[r4 place none] both PCs full at the hard limit: the proof stops, nothing is synced, exit 2', () => {
  const f = setup();
  const fake = path.join(root, 'fake-place-run.mjs');
  fs.writeFileSync(fake, "export async function placeRun({ say }) { say('STOPPED: both PCs full (stand-in)'); return { where: 'none', why: 'both full', line: 'nowhere — both full' }; }\n");
  const hooks = path.join(root, 'fake-place-hooks.mjs'), start = path.join(root, 'fake-place-start.mjs');
  fs.writeFileSync(hooks, [
    `const FAKE = ${JSON.stringify(pathToFileURL(fake).href)};`,
    "export function pick(spec, ctx, next) { return spec === './place-run.mjs' && /\\/red-proof\\.mjs$/.test(ctx.parentURL || '') ? { url: FAKE, shortCircuit: true } : next(spec, ctx); }",
    'export async function resolve(spec, ctx, next) { return pick(spec, ctx, next); }', ''].join('\n'));
  fs.writeFileSync(start, ["import * as m from 'node:module';", `import { pick } from ${JSON.stringify(pathToFileURL(hooks).href)};`,
    `if (m.registerHooks) m.registerHooks({ resolve: pick }); else m.register(${JSON.stringify(pathToFileURL(hooks).href)});`, ''].join('\n'));
  const r = f.run({ NODE_OPTIONS: `--import=${pathToFileURL(start).href}` });
  const out = r.stdout + r.stderr;
  assert.match(out, /^RED-PROOF: STOPPED: both PCs full \(stand-in\)$/m, out);
  assert.equal(f.synced(), false, 'the proof went on to the second PC after STOPPED');
  assert.equal(r.status, 2, out);
});

// Round 4 (Codex, red-proof:2602): placed on the second PC, which then did not answer at the sync: the proof runs here, and
// its run record says so (it kept the second PC's PLACED line).
test('[r4 F5] a second PC that does not answer at the sync: the run record says the proof ran on this PC', () => {
  const f = setup({ sync: 'echo "REMOTE-DOWN: pc-test does not answer"\nexit 4' });
  const r = f.run({ SANAD_TEST_LOAD_THERE: '20', SANAD_TEST_LOAD_HERE: '10' });
  const out = r.stdout + r.stderr;
  assert.match(out, /^RED-PROOF: HERE — pc-test does not answer, so this proof runs on this PC$/m, out);
  const rec = f.records();
  assert.equal(rec.length, 1, out);
  assert.equal(rec[0].placed, 'this PC — pc-test did not answer at the sync');
});
