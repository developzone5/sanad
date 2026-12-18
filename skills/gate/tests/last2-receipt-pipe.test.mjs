// 2026-12-08 (owner, last fix part 2, C7; test 11 problem 13): "A receipt whose output was piped is either counted or
// refused at once with the command to use." Test 11 typed `evidence.mjs --spec <f> 2>&1 | tail -4 | cut -c1-300`: the cut
// receipt line was not counted, and that was found only at the end. The real CLI runs here, through a real shell pipe, and
// the real scanner reads its output as the gate does.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { bashEnv, gitBash } from '../scripts/git-bash.mjs';

const script = fileURLToPath(new URL('../scripts/evidence.mjs', import.meta.url));
const hooks = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'hooks');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'receipt-pipe-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
process.env.SANAD_CHECK_LOCK_DIR = path.join(root, 'locks');
process.env.SANAD_STATE_DIR = path.join(root, 'state');
fs.mkdirSync(process.env.SANAD_STATE_DIR, { recursive: true });
const scan = createRequire(import.meta.url)(path.join(hooks, 'lib', 'transcript-scan.js'));
const slash = (p) => p.replace(/\\/g, '/');
// A real repository for the receipt to bind to, with a test runner that prints as vitest does; the spec and logs sit outside it.
const repo = path.join(root, 'repo');
fs.mkdirSync(path.join(repo, 'node_modules', 'vitest'), { recursive: true });
fs.writeFileSync(path.join(root, 'empty.gitconfig'), '');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(root, 'empty.gitconfig'), GIT_CONFIG_NOSYSTEM: '1' });
const git = (...a) => spawnSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true });
git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'core.autocrlf', 'false');
fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n');
fs.writeFileSync(path.join(repo, 'app.js'), 'export const value = 1;\n');
const runner = path.join(repo, 'node_modules', 'vitest', 'vitest.mjs');
fs.writeFileSync(runner, [
  'for (let i = 0; i < 30; i++) console.log(" ✓ src/app.test.js > case " + i);',
  'console.log("\\n Test Files  1 passed (1)\\n      Tests  30 passed (30)");',
].join('\n'));
git('add', 'app.js', '.gitignore'); git('commit', '-qm', 'fixture');
const spec = path.join(root, 'spec.json');
fs.writeFileSync(spec, JSON.stringify({ executable: process.execPath, args: ['node_modules/vitest/vitest.mjs', 'run', 'src/app.test.js'], cwd: repo, outputRoot: path.join(root, 'out') }));
// The command as the builder types it: the plugin's own evidence.mjs by its absolute path, the one the gate credits.
const typed = `node ${slash(script)} --spec ${slash(spec)} 2>&1 | tail -4 | cut -c1-300`;
const line = `"${slash(process.execPath)}" "${slash(script)}" --spec "${slash(spec)}"`;
const bash = (cmd, env = {}) => spawnSync(gitBash().exe, ['-c', cmd], { encoding: 'utf8', windowsHide: true, env: { ...bashEnv(), ...env } });

let k = 0;
function scanOf(command, output) {
  const at = (n) => new Date(Date.UTC(2026, 11, 8, 6, 0, n)).toISOString();
  const rows = [
    { type: 'assistant', timestamp: at(1), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'e1', name: 'Bash', input: { command } }] } },
    { type: 'user', timestamp: at(2), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'e1', content: output, is_error: false }] } },
  ];
  const f = path.join(root, `t${++k}.jsonl`);
  fs.writeFileSync(f, rows.map((r) => JSON.stringify(r) + '\n').join(''));
  return scan.scanTranscript(f);
}

test('[C7] a run cut by | tail -4 | cut -c1-300 is counted: the gate reads its receipt from the run\'s own record', () => {
  const r = bash(`${line} 2>&1 | tail -4 | cut -c1-300`);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const last = r.stdout.trim().split(/\r?\n/).pop();
  assert.match(last, /^CHECK_COMPLETED \{"runId":"[a-f0-9-]{36}"/, 'the cut line keeps its start');
  assert.equal(last.length, 300, 'the receipt line is cut');
  const res = scanOf(typed, r.stdout);
  assert.equal(res.passingReceipts.length, 1, 'one passing receipt');
  assert.equal(slash(res.passingReceipts[0].cwd), slash(repo));
});

test('[C7] the cut line names a run with no record, or a failed run: no credit', () => {
  const r = bash(`${line} 2>&1 | tail -4 | cut -c1-300`);
  const forged = r.stdout.replace(/"runId":"[a-f0-9-]{36}"/, '"runId":"00000000-0000-4000-8000-000000000000"');
  assert.equal(scanOf(typed, forged).passingReceipts.length, 0, 'no record with that runId');
  const good = fs.readFileSync(runner, 'utf8');
  fs.writeFileSync(runner, 'console.log(" FAIL  src/app.test.js > case 1\\nAssertionError: expected 1 to be 2\\n\\n Test Files  1 failed (1)\\n      Tests  1 failed (1)"); process.exitCode = 1;');
  try {
    const bad = bash(`${line} 2>&1 | tail -4 | cut -c1-300`);
    assert.equal(scanOf(typed, bad.stdout).passingReceipts.length, 0, 'a failed run earns no credit');
  } finally { fs.writeFileSync(runner, good); }
});

// Review by Codex (2026-12-08): `| tail -1` keeps the whole receipt line and drops every test line; a run that tested
// nothing (exit 0) must still earn no credit: its record's own log says so.
test('[C7] a run that tested nothing, cut to its whole receipt line by | tail -1, earns no credit', () => {
  const good = fs.readFileSync(runner, 'utf8');
  fs.writeFileSync(runner, 'console.log("No test files found, exiting with code 0");');
  try {
    const r = bash(`${line} 2>&1 | tail -1`);
    assert.match(r.stdout.trim(), /^CHECK_COMPLETED \{"runId":"[a-f0-9-]{36}".*\}$/, 'the whole receipt line stays');
    assert.equal(scanOf(`node ${slash(script)} --spec ${slash(spec)} 2>&1 | tail -1`, r.stdout).passingReceipts.length, 0);
  } finally { fs.writeFileSync(runner, good); }
});

test('[C7] a run cut by | head says at once, first, how it is counted and the command to run alone', () => {
  const h = bash(`${line} 2>&1 | head -1`);
  // The one line that survives | head -1 is the PIPED line, and it ends with the command to run alone.
  const shown = h.stdout.trim();
  assert.ok(shown.startsWith('PIPED: ') && shown.endsWith(`: node ${slash(script)} --spec ${slash(spec)}`), shown);
});

test('[C7] no PIPED line when the output is not a pipe, or a step runner reads the receipt itself', () => {
  const file = path.join(root, 'plain.out');
  const fd = fs.openSync(file, 'w');
  const plain = spawnSync(process.execPath, [script, '--spec', spec], { stdio: ['ignore', fd, fd], windowsHide: true });
  fs.closeSync(fd);
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /^CHECK_COMPLETED \{"runId":/m, String(plain.status));
  assert.doesNotMatch(text, /PIPED:/);
  const step = bash(`${line} 2>&1 | tail -4`, { SANAD_RUN_STEP: '1' });
  assert.doesNotMatch(step.stdout, /PIPED:/);
  assert.match(step.stdout.trim().split(/\r?\n/).pop(), /^CHECK_COMPLETED \{"runId":/, 'the receipt stays the last line');
});
