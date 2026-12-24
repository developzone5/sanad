import './safe-env.mjs';
// 2026-12-22 (Codex third read of 1.6.5): a --round run left no run record of its own, so a round that passed beside another
// proof in one command counted for nothing. It leaves one now, and the task report still counts its proofs once. The
// repository, the state folder and the timer here are this test's own.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'red-proof.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read3-round-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const state = path.join(root, 'state'), tmp = path.join(root, 'tmp'), repo = path.join(root, 'shop');
process.env.SANAD_STATE_DIR = state;
const { loopStretches } = await import('../scripts/sanad-timer.mjs');
fs.mkdirSync(tmp); fs.mkdirSync(repo);
const gitConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(gitConfig, ['[user]', '\tname = Fixture', '\temail = fixture@example.invalid', ''].join('\n'));
const env = { ...process.env, SANAD_STATE_DIR: state, SANAD_PROJECTS_DIR: path.join(root, 'projects'), SANAD_CODEX_DIR: path.join(root, 'codex'),
  GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1', TMPDIR: tmp, TMP: tmp, TEMP: tmp };
const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env }).trim();
const rule = (on) => fs.writeFileSync(path.join(repo, 'rule.cjs'), `module.exports = { on: ${on} };\n`);

const runs = path.join(state, 'proof', 'runs');
const records = () => (fs.existsSync(runs) ? fs.readdirSync(runs).sort() : []).map((f) => JSON.parse(fs.readFileSync(path.join(runs, f), 'utf8')));
const isRound = (r) => r.argv.includes('--round');
// The round's test commands: check.cjs fails while the rule is off; `never.cjs` always fails.
function round(name, ...files) {
  const file = path.join(root, name + '.json');
  fs.writeFileSync(file, JSON.stringify(files.map((f) => ({ command: [process.execPath, f] }))));
  const args = ['--repo', repo, '--old', old, '--files', 'rule.cjs', '--then-green', '--round', file];
  return { args, r: spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', windowsHide: true, timeout: 300000, cwd: repo, env }) };
}

const failure = '" FAIL  src/a.test.cjs > rules > rule holds\\nAssertionError: expected false to be true"';
rule(false);
fs.writeFileSync(path.join(repo, 'check.cjs'), `if (!require("./rule.cjs").on) { console.log(${failure}); process.exit(1); }\nconsole.log("      Tests  1 passed (1)");\n`);
fs.writeFileSync(path.join(repo, 'never.cjs'), `console.log(${failure}); process.exit(1);\n`);
git('init', '-q'); git('config', 'core.autocrlf', 'false');
git('add', '--all'); git('commit', '-qm', 'off');
const old = git('rev-parse', 'HEAD');
rule(true);
git('commit', '-qam', 'fix');

test('[read3] a passed --then-green round leaves its own run record, and the task report does not count it as one more proof', () => {
  const { args, r } = round('good', 'check.cjs');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const own = records().filter(isRound);
  assert.equal(own.length, 1, 'one record of the round');
  assert.deepEqual(own[0].argv, args);
  assert.deepEqual([own[0].exit, own[0].green], [0, 'passed']);
  assert.match(own[0].verdict, /^RED-PROOF: ROUND ✓/);
  assert.match(own[0].treeStart, /^[0-9a-f]{40,64}$/);
  assert.equal(own[0].treeEnd, own[0].treeStart);
  assert.equal(records().length, 2, 'the round\'s and its one proof\'s');
  const timer = path.join(root, '2026-12-22T1000-shop');
  fs.mkdirSync(timer);
  assert.equal(loopStretches(timer).filter((x) => x.stage === 'proof').length, 1, 'the proof, once');
});

test('[read3] a round with a proof that did not pass leaves no passing record', () => {
  const before = records().length;
  const { r } = round('bad', 'check.cjs', 'never.cjs');
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
  assert.ok(records().length > before);
  const own = records().filter((x) => isRound(x) && x.exit !== 0);
  assert.equal(own.length, 1, 'the failed round has its record too');
  assert.notEqual(own[0].green, 'passed');
});
