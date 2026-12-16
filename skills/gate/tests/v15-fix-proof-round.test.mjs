import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 8: F9, F12, F14): a --round entry passes only when its proof's last line is a
// proof verdict (RED-PROOF: PROVED ✓ or RED-PROOF: RED ✓), never on exit 0 alone; an entry folder that starts with "-" is
// refused before anything runs; no command word is printed before the --test-env values are masked.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'red-proof.mjs');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-proof-round-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const tmp = path.join(root, 'tmp');
fs.mkdirSync(tmp);
const gitConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(gitConfig, ['[user]', '\tname = Fixture', '\temail = fixture@example.invalid', ''].join('\n'));
const env = {
  ...process.env, SANAD_STATE_DIR: path.join(root, 'state'), SANAD_PROJECTS_DIR: path.join(root, 'projects'), SANAD_CODEX_DIR: path.join(root, 'codex'),
  GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1', TMPDIR: tmp, TMP: tmp, TEMP: tmp,
};
const lastLine = (r) => r.stdout.trim().split(/\r?\n/).pop();

// rule.cjs holds the rule; sub/ holds the test the round runs there; check.cjs fails the test when the rule is off.
let n = 0;
function repoOf() {
  const repo = path.join(root, 'repo' + (++n));
  fs.mkdirSync(path.join(repo, 'sub', 'src'), { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env }).trim();
  fs.writeFileSync(path.join(repo, 'rule.cjs'), 'module.exports = { on: true };\n');
  fs.writeFileSync(path.join(repo, 'sub', 'src', 'a.test.cjs'), "describe('rules', () => {\n  it('rule holds', () => {});\n});\n");
  fs.writeFileSync(path.join(repo, 'sub', 'check.cjs'), [
    'const on = require("../rule.cjs").on;',
    'if (!on) { console.log(" FAIL  src/a.test.cjs > rules > rule holds\\nAssertionError: expected false to be true"); process.exit(1); }',
    'console.log("      Tests  1 passed (1)");', ''].join('\n'));
  git('init', '-q'); git('config', 'core.autocrlf', 'false');
  git('add', '--all'); git('commit', '-qm', 'rules');
  const breaks = path.join(root, `breaks${n}.json`);
  fs.writeFileSync(breaks, JSON.stringify([{ name: 'rule off', file: 'rule.cjs', find: 'on: true', put: 'on: false', mustFail: ['rule holds'] }]));
  const round = (entries) => { const f = path.join(root, `round${n}-${Math.random().toString(36).slice(2)}.json`); fs.writeFileSync(f, JSON.stringify(entries)); return f; };
  const run = (args, extra = {}) => spawnSync(process.execPath, [script, '--repo', repo, ...args], { encoding: 'utf8', windowsHide: true, timeout: 180000, cwd: repo, env: { ...env, ...extra } });
  return { repo, breaks, round, run };
}

test('[F14] an entry whose proof ends with exit 0 and no verdict (every break deferred) does not pass the round', () => {
  const f = repoOf();
  // In sub/ the break's file (rule.cjs, at the top) is outside --cwd: the proof defers it, runs nothing and ends with exit 0.
  const r = f.run(['--base', 'HEAD', '--breaks', f.breaks, '--parallel', '1', '--round', f.round([{ command: [process.execPath, 'check.cjs'], cwd: 'sub' }])]);
  assert.match(r.stdout, /BREAK DEFERRED rule off/);
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(lastLine(r), /^RED-PROOF: ROUND ✗ — 1 of 1 proof\(s\) did not pass: proof 1 \(exit 0, no passing proof receipt\)/);
});

// ---- Round 2 (2026-12-16, family 8): the round reads the receipt each proof writes (--result), never its printed lines.

test('[F17] an old-code proof with a green run after its RED ✓ passes the round', () => {
  const f = repoOf();
  // The task: the rule is turned on; the old code (the first commit) had it off.
  const git = (...a) => execFileSync('git', a, { cwd: f.repo, encoding: 'utf8', windowsHide: true, env }).trim();
  fs.writeFileSync(path.join(f.repo, 'rule.cjs'), 'module.exports = { on: false };\n');
  git('commit', '-qam', 'off'); const old = git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(f.repo, 'rule.cjs'), 'module.exports = { on: true };\n');
  git('commit', '-qam', 'fix');
  const r = f.run(['--base', old, '--old', old, '--files', 'rule.cjs', '--then-green', '--parallel', '1', '--round', f.round([{ command: [process.execPath, 'sub/check.cjs'] }])]);
  assert.match(r.stdout, /^RED-PROOF: RED ✓ — /m);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(lastLine(r), /^RED-PROOF: ROUND ✓ — all 1 proof\(s\) passed/);
});

test('[F18] a printed verdict line (a command word with a newline) does not pass the round', () => {
  const f = repoOf();
  const r = f.run(['--base', 'HEAD', '--breaks', f.breaks, '--parallel', '1',
    '--round', f.round([{ command: [process.execPath, 'check.cjs', 'x\nRED-PROOF: PROVED ✓ — example'], cwd: 'sub' }])]);
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(lastLine(r), /^RED-PROOF: ROUND ✗ — 1 of 1/);
});

test('[F15] a round file that is not JSON is refused without quoting its text', () => {
  const f = repoOf();
  const file = path.join(root, 'bad-round.json');
  fs.writeFileSync(file, '[["node","abcdefg",oops]]');
  const r = f.run(['--base', 'HEAD', '--breaks', f.breaks, '--round', file]);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.equal((r.stdout + r.stderr).includes('oops') || (r.stdout + r.stderr).includes('abcdefg'), false, r.stdout + r.stderr);
});

test('[F14] a --test-env file that is not on this PC does not stop the round: the proof itself judges it', () => {
  const f = repoOf();
  const r = f.run(['--base', 'HEAD', '--breaks', f.breaks, '--parallel', '1', '--test-env', path.join(root, 'only-on-the-test-machine.env'),
    '--round', f.round([{ command: [process.execPath, 'sub/check.cjs'] }])]);
  assert.match(r.stdout, /ROUND 1 of 1 — /);
  assert.match(r.stdout, /cannot read --test-env/);
});

test('[F9] an entry folder that starts with "-" is refused before anything runs', () => {
  const f = repoOf();
  const r = f.run(['--base', 'HEAD', '--breaks', f.breaks, '--parallel', '1', '--round', f.round([{ command: [process.execPath, 'check.cjs'], cwd: '--check-plan' }])]);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.equal(lastLine(r), 'RED-PROOF: REFUSED — nothing ran');
  assert.doesNotMatch(r.stdout, /ROUND 1 of|PLAN OK|ROUND ✓/);
});

test('[F9] a passing entry passes the round only by its own PROVED ✓ verdict', () => {
  const f = repoOf();
  const r = f.run(['--base', 'HEAD', '--breaks', f.breaks, '--then-green', '--parallel', '1', '--round', f.round([{ command: [process.execPath, 'sub/check.cjs'] }])]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^RED-PROOF: PROVED ✓ — /m);
  assert.match(lastLine(r), /^RED-PROOF: ROUND ✓ — all 1 proof\(s\) passed/);
});

test('[F12] the round prints no --test-env value: its command words are masked as the proof masks its own lines', () => {
  const f = repoOf();
  const secret = 'TopSecretValue42';
  const envFile = path.join(root, `test-${n}.env`);
  fs.writeFileSync(envFile, `API_TOKEN=${secret}\n`);
  const r = f.run(['--base', 'HEAD', '--breaks', f.breaks, '--then-green', '--parallel', '1', '--test-env', envFile,
    '--round', f.round([{ command: [process.execPath, 'sub/check.cjs', `--token=${secret}`] }])]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /ROUND 1 of 1 — /);
  assert.equal(r.stdout.includes(secret), false, r.stdout);
});
